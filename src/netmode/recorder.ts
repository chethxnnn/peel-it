import { matchesRequest, matchesStatus, parseFilter, type ParsedFilter } from './filter';
import { maskHeaders } from './headers';
import { odataServiceRoot } from '../analysis/odata';
import { putCalls, putConsole, putInteractions, putShots, putUiChanges } from './store';
import {
  NET_INDEX_KEY,
  netActiveKey,
  netMetaKey,
  sessionMode,
  wantsConsole,
  type NetCall,
  type NetConsole,
  type NetInteraction,
  type NetOptions,
  type NetSessionMeta,
  type NetUiChange,
} from './types';

/**
 * Network mode recorder (service worker). Attaches the Chrome DevTools
 * Protocol to the tab - the same source the DevTools Network tab reads -
 * and records every request that passes the filter: headers as sent on
 * the wire (cookies included, masked unless the user opted in), the
 * request payload, the complete response body, timing, initiator stack,
 * redirects, WebSocket frames and server-sent events.
 *
 * Chrome shows its "is debugging this browser" bar while a session
 * runs; cancelling that bar ends the session cleanly (onDetach).
 */

const PROTOCOL = '1.3';
const BINARY_TYPES = new Set(['Image', 'Media', 'Font']);
const MAX_WS_FRAMES = 20000;

interface Live {
  meta: NetSessionMeta;
  filter: ParsedFilter;
  calls: Map<string, NetCall>;
  ignored: Set<string>;
  /** Extra-info headers that can arrive before the main event. */
  reqExtra: Map<string, [string, string][]>;
  resExtra: Map<string, [string, string][]>;
  /** Monotonic start (seconds) per request, for durations. */
  startTs: Map<string, number>;
  clockOffsetMs: number;
  seq: number;
  bytes: number;
  interactions: number;
  uiChanges: number;
  recent: string[];
  flushTimer: ReturnType<typeof setTimeout> | null;
  stopping: boolean;
  /** Child CDP sessions (iframes, workers): sessionId -> "iframe https://..." */
  targets: Map<string, string>;
  errors: number;
  warnings: number;
  failed: number;
  shots: number;
  lastShotAt: number;
  console: boolean;
  /** v1.2: OData service roots seen, and those whose $metadata was loaded. */
  odataRoots?: Set<string>;
  odataMeta?: Set<string>;
}

const live = new Map<number, Live>();
type Exporter = (meta: NetSessionMeta) => Promise<{ fileName: string; bytes: number } | null>;
let exporter: Exporter | null = null;

export function setNetExporter(fn: Exporter): void {
  exporter = fn;
}

function newId(): string {
  return `net-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function headerPairs(obj: Record<string, unknown> | undefined): [string, string][] {
  if (!obj) return [];
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(obj)) {
    for (const line of String(v).split('\n')) out.push([k, line]);
  }
  return out;
}

function isTextMime(mime: string | null): boolean {
  if (mime === null) return false;
  return /^(text\/|application\/(json|.*\+json|javascript|ecmascript|xml|.*\+xml|x-www-form-urlencoded|graphql|ld\+json|x-ndjson|manifest\+json))|svg/.test(mime);
}

function decodeBase64Text(b64: string): string | null {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

async function send<T>(tabId: number, method: string, params?: object, sessionId?: string | null): Promise<T> {
  const target = (sessionId ? { tabId, sessionId } : { tabId }) as chrome.debugger.Debuggee;
  return (await chrome.debugger.sendCommand(target, method, params)) as T;
}

/** Calls from child sessions get prefixed ids so they never collide. */
function key(sid: string | null, id: unknown): string {
  return sid ? `${sid}|${String(id)}` : String(id);
}

function rawId(call: NetCall): string {
  const i = call.requestId.lastIndexOf('|');
  return i < 0 ? call.requestId : call.requestId.slice(i + 1);
}

function sidOf(call: NetCall): string | null {
  const i = call.requestId.lastIndexOf('|');
  return i < 0 ? null : call.requestId.slice(0, i);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Frames "fn (url:line:col)" across async parents, with "(async X)" markers. */
export function flattenStack(stack: any, max = 12): { frames: string[]; chain: string[]; first: any | null } {
  const frames: string[] = [];
  const chain: string[] = [];
  let first: any | null = null;
  let node = stack;
  let depth = 0;
  while (node && depth < 16) {
    if (depth > 0) {
      const d = String(node.description ?? 'async');
      chain.push(d);
      if (frames.length < max) frames.push(`(async ${d})`);
    }
    for (const f of (node.callFrames ?? []) as any[]) {
      if (first === null && f.url) first = f;
      if (frames.length < max) frames.push(`${f.functionName || '(anonymous)'} (${f.url}:${f.lineNumber + 1}:${f.columnNumber + 1})`);
    }
    node = node.parent;
    depth += 1;
  }
  return { frames, chain, first };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const NOISE = /(^chrome-extension:|googletagmanager|google-analytics|googlesyndication|doubleclick|facebook\.net|connect\.facebook|hotjar|clarity\.ms|segment\.(io|com)|mixpanel|amplitude|fullstory|intercom|adservice|criteo|taboola|outbrain|tiktok\.com\/i18n|snap\.licdn)/i;

export function isThirdPartyNoise(url: string | null, text: string): boolean {
  if (url && NOISE.test(url)) return true;
  return /chrome-extension:\/\//.test(text);
}

async function writeIndex(meta: NetSessionMeta): Promise<void> {
  const got = await chrome.storage.session.get(NET_INDEX_KEY);
  const index = Array.isArray(got[NET_INDEX_KEY]) ? (got[NET_INDEX_KEY] as string[]) : [];
  if (!index.includes(meta.id)) index.push(meta.id);
  await chrome.storage.session.set({ [NET_INDEX_KEY]: index, [netMetaKey(meta.id)]: meta });
}

function scheduleFlush(s: Live): void {
  if (s.flushTimer !== null) return;
  s.flushTimer = setTimeout(() => {
    s.flushTimer = null;
    void pushMeta(s);
  }, 600);
}

/** Live icon state: a red count while recording (errors win in Debug). */
function badge(tabId: number, text: string, color = '#ff453a'): void {
  try {
    void chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => undefined);
    void chrome.action.setBadgeTextColor?.({ tabId, color: '#ffffff' })?.catch(() => undefined);
    void chrome.action.setBadgeText({ tabId, text }).catch(() => undefined);
  } catch {
    // No action API in tests.
  }
}

function badgeText(n: number): string {
  return n >= 1000 ? `${Math.floor(n / 1000)}k` : String(n);
}

async function pushMeta(s: Live): Promise<void> {
  s.meta.counts = {
    calls: s.seq,
    ignored: s.ignored.size,
    bytes: s.bytes,
    interactions: s.interactions,
    uiChanges: s.uiChanges,
    errors: s.errors,
    warnings: s.warnings,
    failed: s.failed,
  };
  s.meta.recent = s.recent.slice(-4);
  await chrome.storage.session.set({ [netMetaKey(s.meta.id)]: s.meta });
  if (s.errors > 0 && sessionMode(s.meta.options) !== 'network') badge(s.meta.tabId, `!${badgeText(s.errors)}`, '#ff453a');
  else badge(s.meta.tabId, s.seq > 0 ? badgeText(s.seq) : 'REC', '#ff453a');
  chrome.tabs
    .sendMessage(s.meta.tabId, { type: 'peel:net-tick', counts: s.meta.counts, recent: s.meta.recent })
    .catch(() => undefined);
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`.slice(0, 64);
  } catch {
    return url.slice(0, 64);
  }
}

async function persist(s: Live, call: NetCall): Promise<void> {
  s.calls.delete(call.requestId);
  try {
    await putCalls([call]);
  } catch {
    // storage failure: the call is lost, the session continues
  }
}

// -- CDP event handling ---------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
async function onEvent(s: Live, method: string, p: any, sid: string | null): Promise<void> {
  const tabId = s.meta.tabId;
  const opts = s.meta.options;
  const rk = key(sid, p?.requestId);
  if (method.startsWith('Runtime.') || method.startsWith('Log.') || method.startsWith('Audits.') || method.startsWith('Target.')) {
    await onDebugEvent(s, method, p, sid);
    return;
  }
  switch (method) {
    case 'Network.requestWillBeSent': {
      const id: string = rk;
      if (typeof p.wallTime === 'number') s.clockOffsetMs = p.wallTime * 1000 - p.timestamp * 1000;
      const url: string = p.request.url;
      if (/^(data|blob|chrome-extension|about):/.test(url)) return;
      const root = odataServiceRoot(url);
      if (root !== null) {
        (s.odataRoots ??= new Set()).add(root);
        if (/\$metadata\b/.test(url)) (s.odataMeta ??= new Set()).add(root);
      }
      const existing = s.calls.get(id);
      if (existing !== undefined && p.redirectResponse) {
        const loc = (p.redirectResponse.headers?.location ?? p.redirectResponse.headers?.Location ?? url) as string;
        existing.redirects.push({ url: existing.url, status: p.redirectResponse.status, location: loc });
        existing.url = url;
        existing.method = p.request.method;
        existing.requestHeaders = maskHeaders(headerPairs(p.request.headers), opts.includeSecrets);
        return;
      }
      const type: string = p.type ?? 'Other';
      if (!matchesRequest(s.filter, opts.scope, { url, method: p.request.method, type })) {
        s.ignored.add(id);
        scheduleFlush(s);
        return;
      }
      s.seq += 1;
      s.startTs.set(id, p.timestamp);
      const ini = p.initiator ?? {};
      const flat = flattenStack(ini.stack);
      const frames: any[] = flat.first ? [flat.first] : [];
      const call: NetCall = {
        sessionId: s.meta.id,
        requestId: id,
        seq: s.seq,
        url,
        method: p.request.method,
        type,
        startedAt: Math.round(p.timestamp * 1000 + s.clockOffsetMs),
        endedAt: null,
        status: null,
        statusText: '',
        protocol: null,
        remoteAddress: null,
        mimeType: null,
        requestHeaders: maskHeaders(s.reqExtra.get(id) ?? headerPairs(p.request.headers), opts.includeSecrets),
        responseHeaders: [],
        requestBody: typeof p.request.postData === 'string' ? p.request.postData : null,
        responseBody: null,
        responseBase64: false,
        responseNote: null,
        encodedBytes: null,
        decodedBytes: null,
        cache: null,
        timing: null,
        durationMs: null,
        initiator: {
          type: ini.type ?? 'other',
          url: ini.url ?? frames[0]?.url ?? null,
          line: typeof ini.lineNumber === 'number' ? ini.lineNumber + 1 : frames[0] ? frames[0].lineNumber + 1 : null,
          stack: flat.frames,
          asyncChain: flat.chain,
        },
        redirects: [],
        failed: null,
        pageUrl: p.documentURL ?? '',
        frame: sid ? (s.targets.get(sid) ?? 'child frame') : null,
      };
      s.calls.set(id, call);
      if (p.request.hasPostData && call.requestBody === null) {
        try {
          const r = await send<{ postData: string }>(tabId, 'Network.getRequestPostData', { requestId: p.requestId }, sid);
          call.requestBody = r.postData;
        } catch {
          call.requestBody = '(request body could not be read)';
        }
      }
      s.recent.push(`${call.method} ${pathOf(url)}`);
      scheduleFlush(s);
      return;
    }
    case 'Network.requestWillBeSentExtraInfo': {
      const pairs = headerPairs(p.headers);
      const call = s.calls.get(rk);
      if (call !== undefined) call.requestHeaders = maskHeaders(pairs, opts.includeSecrets);
      else if (!s.ignored.has(rk)) s.reqExtra.set(rk, pairs);
      return;
    }
    case 'Network.responseReceivedExtraInfo': {
      const pairs = headerPairs(p.headers);
      const call = s.calls.get(rk);
      if (call !== undefined && call.status !== null) call.responseHeaders = maskHeaders(pairs, opts.includeSecrets);
      else if (!s.ignored.has(rk)) s.resExtra.set(rk, pairs);
      return;
    }
    case 'Network.responseReceived': {
      const call = s.calls.get(rk);
      if (call === undefined) return;
      const r = p.response;
      if (!matchesStatus(s.filter, r.status)) {
        s.calls.delete(rk);
        s.ignored.add(rk);
        scheduleFlush(s);
        return;
      }
      call.status = r.status;
      if (r.status >= 400) s.failed += 1;
      call.statusText = r.statusText ?? '';
      call.protocol = r.protocol ?? null;
      call.remoteAddress = r.remoteIPAddress ? `${r.remoteIPAddress}:${r.remotePort ?? ''}` : null;
      call.mimeType = r.mimeType ?? null;
      call.responseHeaders = maskHeaders(s.resExtra.get(rk) ?? headerPairs(r.headers), opts.includeSecrets);
      s.resExtra.delete(rk);
      call.cache = r.fromDiskCache
        ? 'disk cache'
        : r.fromServiceWorker
          ? 'service worker'
          : r.fromPrefetchCache
            ? 'prefetch cache'
            : null;
      if (r.timing) {
        const t = r.timing;
        call.timing = {
          requestTime: t.requestTime,
          dnsStart: t.dnsStart,
          dnsEnd: t.dnsEnd,
          connectStart: t.connectStart,
          connectEnd: t.connectEnd,
          sslStart: t.sslStart,
          sslEnd: t.sslEnd,
          sendStart: t.sendStart,
          sendEnd: t.sendEnd,
          receiveHeadersEnd: t.receiveHeadersEnd,
        };
      }
      if (p.type === 'EventSource') call.sse = [];
      return;
    }
    case 'Network.dataReceived':
      return;
    case 'Network.eventSourceMessageReceived': {
      const call = s.calls.get(rk);
      if (call === undefined) return;
      (call.sse ??= []).push({
        t: Math.round(p.timestamp * 1000 + s.clockOffsetMs),
        event: p.eventName ?? '',
        id: p.eventId ?? '',
        data: p.data ?? '',
      });
      return;
    }
    case 'Network.loadingFinished': {
      const call = s.calls.get(rk);
      if (call === undefined) return;
      const startTs = s.startTs.get(rk) ?? p.timestamp;
      call.endedAt = Math.round(p.timestamp * 1000 + s.clockOffsetMs);
      call.durationMs = (p.timestamp - startTs) * 1000;
      call.encodedBytes = p.encodedDataLength ?? null;
      s.bytes += call.encodedBytes ?? 0;
      if (call.timing && typeof call.timing['requestTime'] === 'number') {
        const headersAt = call.timing['requestTime'] + (call.timing['receiveHeadersEnd'] ?? 0) / 1000;
        call.timing['contentDownload'] = Math.max(0, (p.timestamp - headersAt) * 1000);
      }
      await fetchBody(s, call);
      s.recent.push(`${call.method} ${call.status ?? ''} ${pathOf(call.url)}`);
      scheduleFlush(s);
      await persist(s, call);
      return;
    }
    case 'Network.loadingFailed': {
      const call = s.calls.get(rk);
      if (call === undefined) return;
      const startTs = s.startTs.get(rk) ?? p.timestamp;
      call.endedAt = Math.round(p.timestamp * 1000 + s.clockOffsetMs);
      call.durationMs = (p.timestamp - startTs) * 1000;
      s.failed += p.canceled ? 0 : 1;
      call.failed = `${p.errorText ?? 'failed'}${p.canceled ? ' (cancelled)' : ''}${p.blockedReason ? ` (blocked: ${p.blockedReason})` : ''}${p.corsErrorStatus ? ` (CORS: ${p.corsErrorStatus.corsError})` : ''}`;
      call.responseNote = 'no body - the request failed';
      s.recent.push(`${call.method} failed ${pathOf(call.url)}`);
      scheduleFlush(s);
      await persist(s, call);
      return;
    }
    case 'Network.webSocketCreated': {
      const url: string = p.url;
      if (!matchesRequest(s.filter, opts.scope, { url, method: 'GET', type: 'WebSocket' })) {
        s.ignored.add(rk);
        return;
      }
      s.seq += 1;
      const frames: any[] = p.initiator?.stack?.callFrames ?? [];
      s.calls.set(rk, {
        sessionId: s.meta.id,
        requestId: rk,
        seq: s.seq,
        url,
        method: 'GET',
        type: 'WebSocket',
        startedAt: Date.now(),
        endedAt: null,
        status: null,
        statusText: '',
        protocol: 'websocket',
        remoteAddress: null,
        mimeType: null,
        requestHeaders: [],
        responseHeaders: [],
        requestBody: null,
        responseBody: null,
        responseBase64: false,
        responseNote: 'WebSocket - see the messages below',
        encodedBytes: null,
        decodedBytes: null,
        cache: null,
        timing: null,
        durationMs: null,
        initiator: {
          type: p.initiator?.type ?? 'script',
          url: frames[0]?.url ?? null,
          line: frames[0] ? frames[0].lineNumber + 1 : null,
          stack: frames.slice(0, 8).map((f) => `${f.functionName || '(anonymous)'} (${f.url}:${f.lineNumber + 1}:${f.columnNumber + 1})`),
        },
        redirects: [],
        failed: null,
        pageUrl: '',
        wsFrames: [],
      });
      s.recent.push(`WS ${pathOf(url)}`);
      scheduleFlush(s);
      return;
    }
    case 'Network.webSocketWillSendHandshakeRequest': {
      const call = s.calls.get(rk);
      if (call === undefined) return;
      if (typeof p.wallTime === 'number') call.startedAt = Math.round(p.wallTime * 1000);
      call.requestHeaders = maskHeaders(headerPairs(p.request?.headers), opts.includeSecrets);
      return;
    }
    case 'Network.webSocketHandshakeResponseReceived': {
      const call = s.calls.get(rk);
      if (call === undefined) return;
      call.status = p.response?.status ?? null;
      call.statusText = p.response?.statusText ?? '';
      call.responseHeaders = maskHeaders(headerPairs(p.response?.headers), opts.includeSecrets);
      return;
    }
    case 'Network.webSocketFrameSent':
    case 'Network.webSocketFrameReceived': {
      const call = s.calls.get(rk);
      if (call === undefined || call.wsFrames === undefined) return;
      if (call.wsFrames.length >= MAX_WS_FRAMES) return;
      call.wsFrames.push({
        t: Math.round(p.timestamp * 1000 + s.clockOffsetMs),
        dir: method === 'Network.webSocketFrameSent' ? 'sent' : 'received',
        opcode: p.response?.opcode ?? 1,
        data: p.response?.opcode === 2 ? `(binary frame, ${String(p.response?.payloadData ?? '').length} base64 chars)` : (p.response?.payloadData ?? ''),
      });
      return;
    }
    case 'Network.webSocketClosed': {
      const call = s.calls.get(rk);
      if (call === undefined) return;
      call.endedAt = Math.round(p.timestamp * 1000 + s.clockOffsetMs);
      call.durationMs = call.endedAt - call.startedAt;
      await persist(s, call);
      return;
    }
    default:
      return;
  }
}


/* eslint-disable @typescript-eslint/no-explicit-any */
function argText(a: any): string {
  if (a === undefined || a === null) return '';
  if (a.type === 'string') return String(a.value);
  if (a.value !== undefined) {
    try {
      return typeof a.value === 'object' ? JSON.stringify(a.value) : String(a.value);
    } catch {
      return String(a.value);
    }
  }
  if (a.preview?.properties) {
    const props = (a.preview.properties as any[]).map((x) => `${x.name}: ${x.value ?? x.type}`).join(', ');
    return a.subtype === 'array' ? `[${props}]` : `{${props}}`;
  }
  return String(a.description ?? a.type ?? '');
}

const LEVEL: Record<string, string> = {
  error: 'error',
  assert: 'error',
  warning: 'warning',
  warn: 'warning',
  info: 'info',
  log: 'log',
  debug: 'debug',
  verbose: 'verbose',
  trace: 'log',
  dir: 'log',
  table: 'log',
};

async function pushConsole(s: Live, row: Omit<NetConsole, 'sessionId' | 'ignored' | 'pageUrl'>): Promise<void> {
  const opts = s.meta.options;
  // Runtime.enable replays messages logged before the session started
  // (and before a reload): they belong to another page life, so skip them.
  if (row.t < Date.parse(s.meta.startedAt) - 50) return;
  const important = row.level === 'error' || row.level === 'warning';
  if (!important && opts.consoleLevels !== 'all') return;
  const ignored = (opts.ignoreThirdParty ?? true) && isThirdPartyNoise(row.url, row.text);
  const entry: NetConsole = { ...row, sessionId: s.meta.id, ignored, pageUrl: s.meta.pageUrl };
  if (!ignored) {
    if (row.level === 'error') s.errors += 1;
    if (row.level === 'warning') s.warnings += 1;
    if (row.level === 'error') s.recent.push(`ERROR ${row.text.split('\n')[0]?.slice(0, 60) ?? ''}`);
  }
  await putConsole([entry]).catch(() => undefined);
  scheduleFlush(s);
  if (!ignored && row.level === 'error') void shoot(s, `${row.kind}: ${row.text.split('\n')[0]?.slice(0, 120) ?? ''}`);
}

const MAX_SHOTS = 20;

async function shoot(s: Live, reason: string, force = false): Promise<void> {
  const now = Date.now();
  if (!force && (s.shots >= MAX_SHOTS || now - s.lastShotAt < 1500)) return;
  s.lastShotAt = now;
  s.shots += 1;
  try {
    const r = await send<{ data: string }>(s.meta.tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: 60 });
    await putShots([{ sessionId: s.meta.id, t: now, reason, dataUrl: `data:image/jpeg;base64,${r.data}` }]);
  } catch {
    // a screenshot is a bonus; never fail the session for it
  }
}

async function enableChild(s: Live, sid: string): Promise<void> {
  const tabId = s.meta.tabId;
  await send(tabId, 'Network.enable', { maxTotalBufferSize: 128 * 1024 * 1024, maxResourceBufferSize: 32 * 1024 * 1024 }, sid).catch(() => undefined);
  await send(tabId, 'Runtime.enable', {}, sid).catch(() => undefined);
  await send(tabId, 'Runtime.setAsyncCallStackDepth', { maxDepth: 32 }, sid).catch(() => undefined);
  if (s.console) await send(tabId, 'Log.enable', {}, sid).catch(() => undefined);
  await send(tabId, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sid).catch(() => undefined);
  await send(tabId, 'Runtime.runIfWaitingForDebugger', {}, sid).catch(() => undefined);
}

async function onDebugEvent(s: Live, method: string, p: any, sid: string | null): Promise<void> {
  switch (method) {
    case 'Target.attachedToTarget': {
      const info = p.targetInfo ?? {};
      s.targets.set(p.sessionId, `${info.type ?? 'target'} ${info.url ?? ''}`.trim());
      await enableChild(s, p.sessionId);
      return;
    }
    case 'Target.detachedFromTarget':
      return;
    case 'Runtime.consoleAPICalled': {
      if (!s.console) return;
      const flat = flattenStack(p.stackTrace, 8);
      await pushConsole(s, {
        t: Math.round(typeof p.timestamp === 'number' ? p.timestamp : Date.now()),
        kind: 'console',
        level: LEVEL[p.type] ?? 'log',
        text: ((p.args ?? []) as any[]).map(argText).join(' ').slice(0, 4000),
        url: flat.first?.url ?? null,
        line: flat.first ? flat.first.lineNumber + 1 : null,
        column: flat.first ? flat.first.columnNumber + 1 : null,
        stack: flat.frames,
        source: sid ? `console-api (${s.targets.get(sid) ?? 'child'})` : 'console-api',
      });
      return;
    }
    case 'Runtime.exceptionThrown': {
      if (!s.console) return;
      const d = p.exceptionDetails ?? {};
      const desc: string = d.exception?.description ?? d.exception?.value ?? d.text ?? 'Uncaught exception';
      const flat = flattenStack(d.stackTrace, 12);
      const text = String(desc).split('\n')[0] ?? String(desc);
      await pushConsole(s, {
        t: Math.round(typeof p.timestamp === 'number' ? p.timestamp : Date.now()),
        kind: 'exception',
        level: 'error',
        text: `${d.text && !String(desc).startsWith(d.text) && d.text !== 'Uncaught' ? `${d.text} ` : ''}${text}`.slice(0, 4000),
        url: d.url ?? flat.first?.url ?? null,
        line: typeof d.lineNumber === 'number' ? d.lineNumber + 1 : null,
        column: typeof d.columnNumber === 'number' ? d.columnNumber + 1 : null,
        stack: flat.frames.length > 0 ? flat.frames : String(desc).split('\n').slice(1, 13).map((l) => l.trim().replace(/^at /, '')),
        source: 'exception',
      });
      return;
    }
    case 'Log.entryAdded': {
      if (!s.console) return;
      const e = p.entry ?? {};
      const flat = flattenStack(e.stackTrace, 8);
      await pushConsole(s, {
        t: Math.round(typeof e.timestamp === 'number' ? e.timestamp : Date.now()),
        kind: 'log',
        level: LEVEL[e.level] ?? 'info',
        text: String(e.text ?? '').slice(0, 4000),
        url: e.url ?? flat.first?.url ?? null,
        line: typeof e.lineNumber === 'number' ? e.lineNumber + 1 : null,
        column: null,
        stack: flat.frames,
        source: String(e.source ?? 'other'),
        requestId: e.networkRequestId ? key(sid, e.networkRequestId) : null,
      });
      return;
    }
    case 'Audits.issueAdded': {
      if (!s.console) return;
      const issue = p.issue ?? {};
      const details = issue.details ?? {};
      let reqId: string | null = null;
      let url: string | null = null;
      for (const v of Object.values(details) as any[]) {
        if (v?.request?.requestId) reqId = key(sid, v.request.requestId);
        if (v?.request?.url) url = v.request.url;
        if (!url && v?.url) url = v.url;
      }
      let detailText = '';
      try {
        detailText = JSON.stringify(details).slice(0, 600);
      } catch {
        detailText = '';
      }
      await pushConsole(s, {
        t: Date.now(),
        kind: 'issue',
        // Generic issues (form attributes, autofill hints) are advice, not faults.
        level: /^(Generic|LowTextContrast|Quirks|Attribution|Federated|Bounce)/.test(String(issue.code ?? '')) ? 'info' : 'warning',
        text: `${String(issue.code ?? 'Issue').replace(/Issue$/, '')} issue: ${detailText}`,
        url,
        line: null,
        column: null,
        stack: [],
        source: 'issues',
        requestId: reqId,
      });
      return;
    }
    default:
      return;
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

async function fetchBody(s: Live, call: NetCall): Promise<void> {
  if (BINARY_TYPES.has(call.type) && !isTextMime(call.mimeType)) {
    call.responseNote = `binary ${call.mimeType ?? call.type.toLowerCase()} (${call.encodedBytes ?? '?'} bytes) - not inlined`;
    return;
  }
  if (call.status !== null && (call.status === 204 || call.status === 304 || (call.status >= 300 && call.status < 400))) {
    call.responseNote = `no body (status ${call.status})`;
    return;
  }
  try {
    const r = await send<{ body: string; base64Encoded: boolean }>(
      s.meta.tabId,
      'Network.getResponseBody',
      { requestId: rawId(call) },
      sidOf(call),
    );
    if (r.base64Encoded) {
      const text = decodeBase64Text(r.body);
      if (text !== null && (isTextMime(call.mimeType) || !/[\u0000-\u0008\u000e-\u001f]/.test(text.slice(0, 2000)))) {
        call.responseBody = text;
        call.decodedBytes = text.length;
      } else {
        call.responseNote = `binary ${call.mimeType ?? 'data'} (${Math.round((r.body.length * 3) / 4)} bytes) - not inlined`;
        call.decodedBytes = Math.round((r.body.length * 3) / 4);
      }
    } else {
      call.responseBody = r.body;
      call.decodedBytes = r.body.length;
    }
  } catch (err) {
    call.responseNote = `body not available (${err instanceof Error ? err.message : 'Chrome did not keep it'})`;
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId === undefined) return;
  const s = live.get(source.tabId);
  if (s === undefined) return;
  const sid = (source as { sessionId?: string }).sessionId ?? null;
  void onEvent(s, method, params, sid).catch(() => undefined);
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === undefined) return;
  if ((source as { sessionId?: string }).sessionId) return;
  const s = live.get(source.tabId);
  if (s === undefined || s.stopping) return;
  void stopNetSession(source.tabId, reason === 'canceled_by_user' ? 'Chrome debugging bar was cancelled' : `debugger detached (${reason})`, false);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (live.has(tabId)) void stopNetSession(tabId, 'tab closed', false);
});

// -- public API -------------------------------------------------------------

export function activeNetSession(tabId: number): NetSessionMeta | null {
  return live.get(tabId)?.meta ?? null;
}

export async function startNetSession(
  tabId: number,
  options: NetOptions,
  page: { url: string; title: string },
): Promise<{ ok: true; meta: NetSessionMeta } | { ok: false; error: string }> {
  if (live.has(tabId)) return { ok: true, meta: (live.get(tabId) as Live).meta };
  const meta: NetSessionMeta = {
    kind: 'net',
    id: newId(),
    tabId,
    status: 'recording',
    startedAt: new Date().toISOString(),
    endedAt: null,
    pageUrl: page.url,
    title: page.title,
    options,
    counts: { calls: 0, ignored: 0, bytes: 0, interactions: 0, uiChanges: 0, errors: 0, warnings: 0, failed: 0 },
    marks: [],
    recent: [],
    mdFileName: null,
    mdBytes: null,
    error: null,
  };
  try {
    await chrome.debugger.attach({ tabId }, PROTOCOL);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: /already attached/i.test(msg)
        ? 'Another debugger is attached to this tab. Close DevTools for this tab or stop the other tool, then try again.'
        : `Chrome would not let Peel It record this tab (${msg}).`,
    };
  }
  const s: Live = {
    meta,
    filter: parseFilter(options.filter),
    calls: new Map(),
    ignored: new Set(),
    reqExtra: new Map(),
    resExtra: new Map(),
    startTs: new Map(),
    clockOffsetMs: Date.now() - performance.now(),
    seq: 0,
    bytes: 0,
    interactions: 0,
    uiChanges: 0,
    recent: [],
    flushTimer: null,
    stopping: false,
    targets: new Map(),
    errors: 0,
    warnings: 0,
    failed: 0,
    shots: 0,
    lastShotAt: 0,
    console: wantsConsole(sessionMode(options)),
  };
  live.set(tabId, s);
  try {
    await send(tabId, 'Network.enable', {
      maxTotalBufferSize: 512 * 1024 * 1024,
      maxResourceBufferSize: 128 * 1024 * 1024,
      maxPostDataSize: 64 * 1024 * 1024,
    });
    await send(tabId, 'Network.setCacheDisabled', { cacheDisabled: false });
    await send(tabId, 'Page.enable');
    // v1.0: async stacks make "which action sent this call" measurable,
    // and auto-attach brings iframes and workers into the recording.
    await send(tabId, 'Runtime.enable').catch(() => undefined);
    await send(tabId, 'Runtime.setAsyncCallStackDepth', { maxDepth: 32 }).catch(() => undefined);
    if (s.console) {
      await send(tabId, 'Log.enable').catch(() => undefined);
      await send(tabId, 'Audits.enable').catch(() => undefined);
    }
    await send(tabId, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(
      () => undefined,
    );
  } catch (err) {
    live.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
    return { ok: false, error: `Could not start network recording (${err instanceof Error ? err.message : String(err)}).` };
  }
  await writeIndex(meta);
  await chrome.storage.session.set({ [netActiveKey(tabId)]: meta.id });
  if (options.reload) {
    await send(tabId, 'Page.reload', { ignoreCache: false }).catch(() => undefined);
  }
  return { ok: true, meta };
}

export async function recordFromPage(
  tabId: number,
  batch: { interactions?: NetInteraction[]; ui?: NetUiChange[] },
): Promise<void> {
  const s = live.get(tabId);
  if (s === undefined) return;
  const interactions = (batch.interactions ?? []).map((i) => ({ ...i, sessionId: s.meta.id }));
  const ui = (batch.ui ?? []).map((u) => ({ ...u, sessionId: s.meta.id }));
  s.interactions += interactions.filter((i) => i.kind !== 'navigate').length;
  s.uiChanges += ui.length;
  await Promise.all([putInteractions(interactions), putUiChanges(ui)]).catch(() => undefined);
  scheduleFlush(s);
}

/** Debug mode: the user says "this is the bug" (screenshot + mark). */
export async function markBug(tabId: number, note: string): Promise<boolean> {
  const s = live.get(tabId);
  if (s === undefined) return false;
  (s.meta.marks ??= []).push({ t: Date.now(), note: note.slice(0, 500) });
  s.recent.push('BUG MARKED');
  await shoot(s, `bug mark${note ? `: ${note.slice(0, 100)}` : ''}`, true);
  await pushMeta(s);
  return true;
}

export async function noteLastMark(tabId: number, note: string): Promise<boolean> {
  const s = live.get(tabId);
  const last = s?.meta.marks?.at(-1);
  if (s === undefined || last === undefined) return false;
  last.note = note.slice(0, 500);
  await pushMeta(s);
  return true;
}

/** Combined mode: tie a finished peel on this tab to its recording. */
export async function linkPeel(tabId: number, peel: { jobId: string; at: number; title: string }): Promise<boolean> {
  const s = live.get(tabId);
  if (s === undefined || s.stopping) return false;
  s.meta.peels = [...(s.meta.peels ?? []), peel].slice(-20);
  await pushMeta(s);
  return true;
}

/**
 * v1.2: an OData app often never loads $metadata (it was cached, or the
 * app is not UI5). It holds the field labels, types and keys the field
 * map needs, so Peel It reads it once from the page itself (same origin,
 * the user's own session, a plain GET) and the recorder records it like
 * any other call.
 */
async function fetchODataMetadata(s: Live): Promise<void> {
  let pageOrigin = '';
  try {
    const tab = await chrome.tabs.get(s.meta.tabId).catch(() => null);
    pageOrigin = new URL(tab?.url ?? s.meta.pageUrl).origin;
  } catch {
    return;
  }
  const missing = [...(s.odataRoots ?? [])].filter((r) => !(s.odataMeta ?? new Set()).has(r) && r.startsWith(pageOrigin)).slice(0, 3);
  for (const root of missing) {
    const expression = `fetch(${JSON.stringify(`${root}$metadata`)}, { credentials: 'include', headers: { Accept: 'application/xml' } }).then((r) => r.status).catch(() => 0)`;
    await Promise.race([
      send(s.meta.tabId, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }).catch(() => undefined),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
  }
  if (missing.length > 0) await new Promise((r) => setTimeout(r, 300));
}

export async function stopNetSession(tabId: number, reason: string | null, detach = true): Promise<NetSessionMeta | null> {
  const s = live.get(tabId);
  if (s === undefined || s.stopping) return s?.meta ?? null;
  s.stopping = true;
  s.meta.status = 'stopping';
  await chrome.storage.session.set({ [netMetaKey(s.meta.id)]: s.meta });
  // Ask the page for its last interaction batch, then give it a beat.
  await chrome.tabs.sendMessage(tabId, { type: 'peel:net-scan-end' }).catch(() => undefined);
  await fetchODataMetadata(s);
  await new Promise((r) => setTimeout(r, 450));
  // Calls still open (long polls, open sockets and streams) are kept
  // as they stand at stop time.
  for (const call of [...s.calls.values()]) {
    if (call.status !== null && call.responseBody === null && call.type !== 'WebSocket' && call.sse === undefined) {
      await fetchBody(s, call);
    }
    if (call.endedAt === null) call.responseNote = call.responseNote ?? 'still open when recording stopped';
    await persist(s, call);
  }
  if (detach) await chrome.debugger.detach({ tabId }).catch(() => undefined);
  live.delete(tabId);
  badge(tabId, '', '#1f8a3d');
  if (s.flushTimer !== null) clearTimeout(s.flushTimer);
  s.meta.endedAt = new Date().toISOString();
  s.meta.counts = {
    calls: s.seq,
    ignored: s.ignored.size,
    bytes: s.bytes,
    interactions: s.interactions,
    uiChanges: s.uiChanges,
    errors: s.errors,
    warnings: s.warnings,
    failed: s.failed,
  };
  s.meta.recent = s.recent.slice(-4);
  s.meta.error = reason !== null && reason !== 'stopped' ? `Stopped: ${reason}.` : null;
  await chrome.storage.session.remove(netActiveKey(tabId));
  try {
    const exported = exporter !== null ? await exporter(s.meta) : null;
    if (exported !== null) {
      s.meta.mdFileName = exported.fileName;
      s.meta.mdBytes = exported.bytes;
    }
    s.meta.status = 'done';
  } catch (err) {
    s.meta.status = 'done';
    s.meta.error = `The file could not be written automatically (${err instanceof Error ? err.message : String(err)}); download it from the panel.`;
  }
  await chrome.storage.session.set({ [netMetaKey(s.meta.id)]: s.meta });
  return s.meta;
}
