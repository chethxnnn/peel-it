import { redactSecrets, scrubTokenLike } from '../capture/redact';
import type { DeepCall, DeepEvent } from '../shared/evidence';

/**
 * Shaping for Deep Watch records (Phase 2).
 *
 * The page-world recorder stores RAW records in the page. Everything
 * in this module runs inside the extension, at harvest time, before
 * anything is stored: URLs are scrubbed, bodies are redacted and
 * truncated, stacks are cut to their top frames, and each call is
 * judged for relevance against the peeled component's tokens.
 *
 * Trust model (stated in the MD's coverage note): MAIN-world records
 * are page-grade claims - the page could in principle forge them.
 * The worker therefore cross-checks harvested fetch/XHR calls
 * against its own webRequest baseline (extension-grade: method, URL,
 * status). A call the baseline also saw is marked corroborated; the
 * renderer says so. Bodies and stacks exist only in the page-grade
 * record and are labelled as such by the format.
 */

export interface RawDeepRecord {
  kind: string;
  atMs?: number;
  method?: string;
  url?: string;
  status?: number | null;
  durationMs?: number | null;
  requestBody?: string | null;
  responseBody?: string | null;
  stack?: string;
  direction?: string;
  data?: string;
  outcome?: string;
  href?: string;
}

export interface BaselineEntry {
  method: string;
  /** Scrubbed URL. */
  url: string;
  status: number | null;
  /** Milliseconds since the watch started, when the worker knows it. */
  atMs?: number;
}

const BODY_CAP = 1500;
export const INTERACTION_WINDOW_MS = 2500;
const STACK_FRAMES = 3;

export function shapeUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return scrubTokenLike(`${parsed.origin}${parsed.pathname}`);
  } catch {
    return scrubTokenLike(raw.split(/[?#]/)[0] ?? raw).slice(0, 300);
  }
}

export function shapeBody(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const redacted = redactSecrets(raw);
  return redacted.length > BODY_CAP ? `${redacted.slice(0, BODY_CAP)}...` : redacted;
}

export function shapeStack(raw: string | undefined): string | null {
  if (!raw) return null;
  const frames = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at ') || line.includes('://'))
    // The recorder's own wrapper frames lead every stack it captures;
    // they are our plumbing, not the page's caller. Drop them so the
    // "called from" line starts at the page code that made the call
    // (v0.5.4, from the second live Deep Watch audit).
    .filter((line) => !line.includes('chrome-extension://'))
    .slice(0, STACK_FRAMES)
    .map((line) => scrubTokenLike(line.replace(/^at\s+/, '')).slice(0, 160));
  return frames.length > 0 ? frames.join(' <- ') : null;
}

/**
 * Component tokens for the relevance judgement: the digest root's id
 * and classes, distinctive child ids, and the words of the user's
 * note. Short or generic tokens are dropped - a token that matches
 * everything proves nothing.
 */
export function componentTokens(input: {
  rootId: string | null;
  rootClasses: string[];
  childIds: string[];
  note: string;
}): string[] {
  const raw = [
    input.rootId ?? '',
    ...input.rootClasses,
    ...input.childIds,
    ...input.note.split(/[^A-Za-z0-9_-]+/),
  ];
  const seen = new Set<string>();
  for (const token of raw) {
    const t = token.trim().toLowerCase();
    if (t.length >= 5) seen.add(t);
  }
  return [...seen];
}

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Relevance, precision-first (v0.5.4): a call counts as
 * component-relevant when a component token appears in its URL,
 * bodies or stack, OR when its hostname exactly equals a trusted
 * endpoint host (an origin the page was observed calling, or the
 * host named by a found endpoint recipe). Substring matching against
 * bundle-extracted origins is banned here: v0.5.3 fed every extracted
 * origin's first label in as a token, and ads/telemetry hosts
 * (pagead2, unagi) matched, producing five false "matched" calls in
 * the second live audit. A missed match is an honest negative; a
 * false match is a lie in the evidence.
 */
function isRelevant(
  call: { url: string; requestBody: string | null; responseBody: string | null; stackTop: string | null },
  tokens: string[],
  relevantHosts: string[],
): boolean {
  const host = hostnameOf(call.url);
  if (host !== null && relevantHosts.includes(host)) return true;
  if (tokens.length === 0) return false;
  const haystack = `${call.url}\n${call.requestBody ?? ''}\n${call.responseBody ?? ''}\n${call.stackTop ?? ''}`.toLowerCase();
  return tokens.some((token) => haystack.includes(token));
}

export interface ShapedDeep {
  calls: DeepCall[];
  events: DeepEvent[];
  totals: { allCalls: number; relevantCalls: number };
  recorderInstalledAtMs: number | null;
  capped: boolean;
}

/**
 * Shape the raw recorder output plus the worker's webRequest
 * baseline into the DeepWatch call/event lists. Baseline entries
 * that no page-grade call accounts for are appended as their own
 * rows (channel 'webrequest', bodies null): they are the calls the
 * page-world wrappers could not see (subresources, beacons), and
 * they are extension-grade by construction.
 */
export function shapeDeepRecords(input: {
  raw: RawDeepRecord[];
  baseline: BaselineEntry[];
  tokens: string[];
  /** Trusted endpoint hostnames for exact-match relevance (v0.5.4). */
  relevantHosts?: string[];
  /**
   * performance.now() stamps of clicks/inputs inside the component
   * (v0.7.0). A call that starts within INTERACTION_WINDOW_MS after
   * one is the component's own traffic: typing "head" into a search
   * box and seeing /api/suggest four times is the clearest relevance
   * signal there is, and token matching alone missed it whenever the
   * endpoint was same-origin and named nothing from the DOM.
   */
  interactionTimesMs?: number[];
  /**
   * The captured page's URL (v0.7.0). Page code often calls fetch with
   * a RELATIVE url ("/api/suggest"); unresolved, it never matched the
   * baseline's absolute URL, so every such call appeared twice.
   */
  pageUrl?: string;
  capped: boolean;
}): ShapedDeep {
  const absolute = (raw: string): string => {
    if (input.pageUrl === undefined) return raw;
    try {
      return new URL(raw, input.pageUrl).href;
    } catch {
      return raw;
    }
  };
  const relevantHosts = (input.relevantHosts ?? []).map((h) => h.toLowerCase());
  const times = input.interactionTimesMs ?? [];
  const followsInteraction = (atMs: number): boolean =>
    times.some((t) => atMs >= t && atMs - t <= INTERACTION_WINDOW_MS);
  const calls: DeepCall[] = [];
  const events: DeepEvent[] = [];
  let installedAtMs: number | null = null;

  const baselinePool = [...input.baseline];
  const takeBaseline = (method: string, url: string): BaselineEntry | null => {
    const idx = baselinePool.findIndex((b) => b.method === method && b.url === url);
    if (idx === -1) return null;
    return baselinePool.splice(idx, 1)[0] ?? null;
  };

  for (const record of input.raw) {
    const atMs = typeof record.atMs === 'number' ? record.atMs : 0;
    switch (record.kind) {
      case 'recorder-installed':
        installedAtMs = atMs;
        events.push({ kind: 'recorder', detail: 'Deep Watch recorder installed in the page.', atMs });
        break;
      case 'fetch':
      case 'beacon':
      case 'xhr': {
        const url = shapeUrl(absolute(record.url ?? ''));
        const corroborated = takeBaseline(record.method ?? 'GET', url);
        const call: DeepCall = {
          channel: record.kind as DeepCall['channel'],
          method: record.method ?? 'GET',
          url,
          status: record.status ?? corroborated?.status ?? null,
          durationMs: record.durationMs ?? null,
          requestBody: shapeBody(record.requestBody),
          responseBody: shapeBody(record.responseBody),
          stackTop: shapeStack(record.stack),
          atMs,
          relevant: false,
        };
        call.relevant =
          isRelevant(call, input.tokens, relevantHosts) || followsInteraction(call.atMs);
        calls.push(call);
        break;
      }
      case 'websocket-open':
        events.push({
          kind: 'websocket-open',
          detail: `WebSocket opened: ${shapeUrl(record.url ?? '')}`,
          atMs,
        });
        break;
      case 'websocket-message':
        events.push({
          kind: 'websocket-message',
          detail: `WebSocket ${record.direction ?? ''} message: ${shapeBody(record.data) ?? '[non-text]'}`,
          atMs,
        });
        break;
      case 'geolocation':
        events.push({
          kind: 'geolocation',
          detail: `The page called navigator.geolocation.${record.method ?? 'getCurrentPosition'} (the call is recorded; coordinates are never recorded).`,
          atMs,
        });
        break;
      case 'geolocation-result':
        events.push({
          kind: 'geolocation',
          detail: `geolocation.${record.method ?? 'getCurrentPosition'} finished: ${record.outcome ?? 'unknown'}.`,
          atMs,
        });
        break;
      default:
        break;
    }
  }

  for (const leftover of baselinePool) {
    const call: DeepCall = {
      channel: 'webrequest',
      method: leftover.method,
      url: leftover.url,
      status: leftover.status,
      durationMs: null,
      requestBody: null,
      responseBody: null,
      stackTop: null,
      atMs: leftover.atMs ?? 0,
      relevant: false,
    };
    call.relevant =
          isRelevant(call, input.tokens, relevantHosts) || followsInteraction(call.atMs);
    calls.push(call);
  }

  calls.sort((a, b) => a.atMs - b.atMs);
  events.sort((a, b) => a.atMs - b.atMs);
  return {
    calls,
    events,
    totals: {
      allCalls: calls.length,
      relevantCalls: calls.filter((c) => c.relevant).length,
    },
    recorderInstalledAtMs: installedAtMs,
    capped: input.capped,
  };
}
