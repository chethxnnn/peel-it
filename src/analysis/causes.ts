import type { NetCall, NetConsole } from '../netmode/types';
import { jsonStrings } from './flow';

/**
 * Likely causes (pure, v1.0) for Debug mode. Deterministic rules over
 * recorded facts - no AI, no guessing. Each cause carries:
 *   confidence  measured: the facts alone show it (a 500, a CORS block)
 *               likely:   two facts line up (a call then a TypeError)
 *               possible: a pattern worth checking
 *   evidence    the lines it rests on, with call numbers
 *   confirm     how to check it in one step
 */

export type Confidence = 'measured' | 'likely' | 'possible';

export interface Cause {
  rule: string;
  title: string;
  confidence: Confidence;
  evidence: string[];
  confirm: string;
  calls: number[];
  t: number;
  /** Rank score (higher first); exposed for tests. */
  score: number;
}

function path(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`.slice(0, 90);
  } catch {
    return url.slice(0, 90);
  }
}

function label(c: NetCall): string {
  return `#${c.seq} ${c.method} ${path(c.url)} -> ${c.failed ?? c.status ?? 'pending'}`;
}

/** A human message from an error body: message / error / detail / title. */
export function bodyMessage(body: string | null): string | null {
  if (!body) return null;
  const t = body.trim();
  if (t.startsWith('{')) {
    try {
      const o = JSON.parse(t) as Record<string, unknown>;
      for (const k of ['message', 'error_description', 'error', 'detail', 'title', 'msg', 'reason']) {
        const v = o[k];
        if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 200);
        if (v && typeof v === 'object' && typeof (v as { message?: unknown }).message === 'string')
          return String((v as { message: string }).message).slice(0, 200);
      }
      if (Array.isArray(o['errors']) && o['errors'].length > 0) {
        const e = o['errors'][0] as { message?: unknown };
        if (typeof e?.message === 'string') return e.message.slice(0, 200);
      }
    } catch {
      // fall through
    }
  }
  if (t.startsWith('<')) {
    const title = /<title>([^<]{1,160})<\/title>/i.exec(t)?.[1] ?? /<h1[^>]*>([^<]{1,160})</i.exec(t)?.[1];
    return title ? title.trim() : null;
  }
  return t.split('\n')[0]?.slice(0, 200) ?? null;
}

/** Field errors from a 400/422 body: ["email: is invalid"] */
export function fieldErrors(body: string | null): string[] {
  if (!body) return [];
  try {
    const o = JSON.parse(body) as Record<string, unknown>;
    const out: string[] = [];
    const errs = (o['errors'] ?? o['fieldErrors'] ?? o['details'] ?? o['issues']) as unknown;
    if (Array.isArray(errs)) {
      for (const e of errs.slice(0, 8)) {
        if (e && typeof e === 'object') {
          const r = e as Record<string, unknown>;
          const field = r['field'] ?? r['path'] ?? r['param'] ?? r['loc'] ?? r['property'];
          const msg = r['message'] ?? r['msg'] ?? r['error'];
          if (msg !== undefined) out.push(`${field !== undefined ? `${Array.isArray(field) ? field.join('.') : String(field)}: ` : ''}${String(msg)}`);
        } else if (typeof e === 'string') out.push(e);
      }
    } else if (errs && typeof errs === 'object') {
      for (const [k, v] of Object.entries(errs).slice(0, 8)) out.push(`${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
    }
    return out.map((x) => x.slice(0, 160));
  } catch {
    return [];
  }
}

/** The property a TypeError says was missing: "reading 'items'" -> items. */
export function missingProperty(text: string): string | null {
  const m =
    /reading '([^']+)'/.exec(text) ??
    /evaluating '[^']*?\.([A-Za-z_$][\w$]*)'/.exec(text) ??
    /\.([A-Za-z_$][\w$]*) is undefined/.exec(text) ??
    /Cannot read property '([^']+)'/.exec(text) ??
    /can't access property "([^"]+)"/.exec(text);
  return m?.[1] ?? null;
}

function bodyHasKey(body: string | null, key: string): boolean {
  if (!body) return false;
  return jsonStrings(body, 0, 2000).some((s) => s.path === key || s.path.endsWith(`.${key}`) || s.path.includes(`.${key}.`) || s.path.startsWith(`${key}.`) || s.path.startsWith(`${key}[`)) || new RegExp(`"${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:`).test(body);
}

const CONF_SCORE: Record<Confidence, number> = { measured: 300, likely: 200, possible: 100 };

/** "fn (file:line:col)" -> { fn, file } */
export function parseFrame(frame: string): { fn: string; file: string } {
  const f = frame.trim().replace(/^at\s+/, '');
  const paren = /^(.*?)\s*\((.+)\)$/.exec(f);
  let fn = paren ? (paren[1] ?? '') : '';
  let loc = paren ? (paren[2] ?? '') : f;
  if (!paren && !/^[a-z]+:\/\//i.test(f) && /\s/.test(f)) {
    // "fn file:line:col" without parentheses
    const i = f.lastIndexOf(' ');
    fn = f.slice(0, i);
    loc = f.slice(i + 1);
  }
  loc = loc.replace(/(:\d+){1,2}$/, '');
  let file = loc;
  try {
    file = new URL(loc).pathname;
  } catch {
    // keep as is
  }
  fn = fn.replace(/^async\s+/, '').trim();
  return { fn: /^(anonymous|<anonymous>|eval)$/.test(fn) ? '' : fn, file };
}

/** How strongly a call is tied to an error: shared frames first, then an error status. */
export function linkScore(c: NetCall, e: NetConsole): { score: number; sharedFrame: string | null } {
  let score = 0;
  let sharedFrame: string | null = null;
  const callFrames = (c.initiator?.stack ?? []).map(parseFrame);
  const errFrames = e.stack.map(parseFrame);
  for (const ef of errFrames) {
    if (ef.fn !== '' && callFrames.some((cf) => cf.fn === ef.fn)) {
      score += 100;
      sharedFrame = ef.fn;
      break;
    }
  }
  if (sharedFrame === null && errFrames.some((ef) => ef.file !== '' && callFrames.some((cf) => cf.file === ef.file))) score += 30;
  if (c.status !== null && c.status >= 400) score += 60;
  if (['XHR', 'Fetch'].includes(c.type)) score += 5;
  return { score, sharedFrame };
}

export function findCauses(calls: NetCall[], consoleRows: NetConsole[], marks: { t: number; note: string }[] = []): Cause[] {
  const causes: Cause[] = [];
  const errors = consoleRows.filter((c) => !c.ignored && c.level === 'error');
  const warnings = consoleRows.filter((c) => !c.ignored && c.level === 'warning');
  const add = (c: Omit<Cause, 'score'>): void => {
    const nearMark = marks.some((m) => Math.abs(m.t - c.t) < 10000) ? 50 : 0;
    causes.push({ ...c, score: CONF_SCORE[c.confidence] + nearMark });
  };
  const okByOrigin = new Map<string, number>();

  for (const c of calls) {
    let origin = '';
    try {
      origin = new URL(c.url).origin;
    } catch {
      // ''
    }
    const t = c.endedAt ?? c.startedAt;
    if (c.failed !== null) {
      if (/cancel/i.test(c.failed) && !/CORS|blocked/i.test(c.failed)) continue;
      if (/CORS/i.test(c.failed) || /cors/i.test(c.responseNote ?? '')) {
        add({
          rule: 'cors-block',
          title: `The browser blocked ${c.method} ${path(c.url)} (CORS)`,
          confidence: 'measured',
          evidence: [label(c), `Chrome reported: ${c.failed}`],
          confirm: `Check that the server answers ${origin} with Access-Control-Allow-Origin (and Allow-Credentials if cookies are sent), including on the OPTIONS preflight.`,
          calls: [c.seq],
          t,
        });
      } else if (/\.(m?js|css)(\?|$)/.test(c.url) || c.type === 'Script' || c.type === 'Stylesheet') {
        add({
          rule: 'asset-load',
          title: `A ${c.type === 'Stylesheet' ? 'stylesheet' : 'script'} failed to load: ${path(c.url)}`,
          confidence: 'measured',
          evidence: [label(c)],
          confirm: 'Open the URL directly. A 404 after a deploy usually means a stale cached page pointing at old chunk names, or a wrong base path.',
          calls: [c.seq],
          t,
        });
      } else if (/ERR_(CONNECTION_REFUSED|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|CONNECTION_RESET|TIMED_OUT|ADDRESS_UNREACHABLE|CERT)/.test(c.failed)) {
        add({
          rule: 'unreachable',
          title: `${c.method} ${path(c.url)} never reached a server`,
          confidence: 'measured',
          evidence: [label(c)],
          confirm: /REFUSED/.test(c.failed) ? `Is the API server running on ${origin}?` : `Check DNS, network and certificates for ${origin}.`,
          calls: [c.seq],
          t,
        });
      } else if (/blocked/i.test(c.failed)) {
        add({
          rule: 'blocked',
          title: `Chrome blocked ${c.method} ${path(c.url)}`,
          confidence: 'measured',
          evidence: [label(c)],
          confirm: 'An ad blocker, Content Security Policy or mixed-content rule stopped it; the reason is in the evidence line.',
          calls: [c.seq],
          t,
        });
      }
      continue;
    }
    if (c.status === null) continue;
    if (c.status < 400) {
      okByOrigin.set(origin, c.seq);
      continue;
    }
    const msg = bodyMessage(c.responseBody);
    if (c.status >= 500) {
      add({
        rule: 'server-error',
        title: `The server failed on ${c.method} ${path(c.url)} (${c.status})`,
        confidence: 'measured',
        evidence: [label(c), ...(msg ? [`Server said: "${msg}"`] : [])],
        confirm: 'Find this request in the server logs at the time shown; the back end threw while handling it.',
        calls: [c.seq],
        t,
      });
    } else if (c.status === 401 || c.status === 403) {
      const before = okByOrigin.get(origin);
      add({
        rule: 'auth',
        title: `${c.status === 401 ? 'Not signed in' : 'Not allowed'} on ${c.method} ${path(c.url)} (${c.status})`,
        confidence: before !== undefined ? 'likely' : 'measured',
        evidence: [label(c), ...(before !== undefined ? [`Earlier call #${before} to the same server succeeded, so the session or token likely expired or was not sent.`] : []), ...(msg ? [`Server said: "${msg}"`] : [])],
        confirm: before !== undefined ? 'Compare the Authorization / Cookie headers of the two calls (fingerprints in the call detail): a changed or missing fingerprint points at token refresh.' : 'Check that this request sends the credential the API expects.',
        calls: before !== undefined ? [before, c.seq] : [c.seq],
        t,
      });
    } else if (c.status === 400 || c.status === 422) {
      const fe = fieldErrors(c.responseBody);
      add({
        rule: 'validation',
        title: `The server rejected the data sent to ${c.method} ${path(c.url)} (${c.status})`,
        confidence: 'measured',
        evidence: [label(c), ...(fe.length > 0 ? fe.map((x) => `Field error: ${x}`) : msg ? [`Server said: "${msg}"`] : []), ...(c.requestBody ? [`Sent: ${c.requestBody.slice(0, 200)}`] : [])],
        confirm: 'Compare the request body with what the endpoint expects; the field errors name the fields.',
        calls: [c.seq],
        t,
      });
    } else if (c.status === 404) {
      add({
        rule: 'not-found',
        title: `${c.method} ${path(c.url)} returned 404`,
        confidence: 'measured',
        evidence: [label(c), ...(msg ? [`Server said: "${msg}"`] : [])],
        confirm: 'Check the URL the code builds (ids, base path, API version) against the routes the server has.',
        calls: [c.seq],
        t,
      });
    } else if (c.status === 429) {
      add({
        rule: 'rate-limit',
        title: `Rate limited on ${path(c.url)} (429)`,
        confidence: 'measured',
        evidence: [label(c), ...(c.responseHeaders.filter(([k]) => /retry-after|ratelimit/i.test(k)).map(([k, v]) => `${k}: ${v}`))],
        confirm: 'Look for repeated calls (the loop rule) or missing debounce.',
        calls: [c.seq],
        t,
      });
    }
  }

  // TypeError after a response: the UI expected a field the response lacks.
  // Candidates are JSON responses that ended up to 3 s before the error and lack
  // the field. Ranked by: a shared stack frame between the error and the call's
  // initiator (the same code path), then an error status, then recency. A ping
  // that merely happened to finish last no longer wins.
  const chained = new Set<number>();
  for (const e of errors) {
    const prop = missingProperty(e.text);
    if (prop === null) continue;
    const before = calls.filter(
      (c) => c.endedAt !== null && c.endedAt <= e.t + 50 && e.t - (c.endedAt as number) <= 3000 && c.responseBody !== null && /json/i.test(c.mimeType ?? ''),
    );
    const lackingAll = before.filter((c) => !bodyHasKey(c.responseBody, prop));
    const ranked = lackingAll
      .map((c) => ({ c, s: linkScore(c, e) }))
      .sort((a, b) => b.s.score - a.s.score || (b.c.endedAt as number) - (a.c.endedAt as number));
    const best = ranked[0];
    if (best) {
      const lacking = best.c;
      const errShape = lacking.status !== null && lacking.status >= 400;
      const gap = Math.max(0, Math.round(e.t - (lacking.endedAt as number)));
      const firstLine = e.text.split('\n')[0] as string;
      const why = best.s.sharedFrame ? `The error and the call share the code path ${best.s.sharedFrame}.` : null;
      if (errShape) {
        // One causal chain instead of three separate findings.
        chained.add(lacking.seq);
        const msg = bodyMessage(lacking.responseBody);
        add({
          rule: 'chain',
          title: `${lacking.method} ${path(lacking.url)} failed (${lacking.status}), then the UI read "${prop}" from the error body and crashed`,
          confidence: best.s.sharedFrame || lackingAll.length === 1 ? 'measured' : 'likely',
          evidence: [
            `1. ${label(lacking)}${msg ? ` - server said: "${msg}"` : ''}`,
            `2. The error body has no "${prop}" field.`,
            `3. ${gap} ms later: ${firstLine}`,
            ...(e.stack[0] ? [`At: ${e.stack[0]}`] : []),
            ...(why ? [why] : []),
          ],
          confirm: `Fix the server error first (server logs at this time), then make the code at the first stack frame check the response status before reading "${prop}".`,
          calls: [lacking.seq],
          t: lacking.startedAt,
        });
      } else {
        add({
          rule: 'shape-mismatch',
          title: `The UI read "${prop}" from a response that does not have it`,
          confidence: best.s.sharedFrame ? 'likely' : 'possible',
          evidence: [
            `${label(lacking)} ended ${gap} ms before the error`,
            `Error: ${firstLine}`,
            ...(e.stack[0] ? [`At: ${e.stack[0]}`] : []),
            `The response body has no "${prop}" field.`,
            ...(why ? [why] : []),
          ],
          confirm: `Open the code at the first stack frame and guard the read of "${prop}".`,
          calls: [lacking.seq],
          t: e.t,
        });
      }
    } else {
      add({
        rule: 'undefined-read',
        title: `Code read "${prop}" of undefined`,
        confidence: 'possible',
        evidence: [`Error: ${e.text.split('\n')[0]}`, ...(e.stack[0] ? [`At: ${e.stack[0]}`] : [])],
        confirm: 'Check where the object comes from at the first stack frame; it was not set yet (async timing) or came back empty.',
        calls: [],
        t: e.t,
      });
    }
  }
  // A server error that is already the first link of a chain is not listed twice.
  for (let i = causes.length - 1; i >= 0; i--) {
    const c = causes[i] as Cause;
    if (c.rule !== 'chain' && c.calls.length === 1 && chained.has(c.calls[0] as number) && ['server-error', 'validation', 'not-found', 'auth'].includes(c.rule)) causes.splice(i, 1);
  }

  for (const e of [...errors, ...warnings]) {
    const text = e.text;
    if (/ChunkLoadError|Loading chunk \S+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module/i.test(text)) {
      add({ rule: 'chunk-load', title: 'A code chunk failed to load', confidence: 'measured', evidence: [text.split('\n')[0] as string], confirm: 'A deploy replaced the chunk files while this page was open, or the base path is wrong. Reload; if it persists, check the asset URL.', calls: [], t: e.t });
    } else if (/hydrat|did not match\. Server|Text content does not match server-rendered/i.test(text)) {
      add({ rule: 'hydration', title: 'Server and client rendered different HTML (hydration mismatch)', confidence: 'measured', evidence: [text.split('\n')[0] as string], confirm: 'Look for values that differ between server and browser: dates, random ids, window checks, locale formatting.', calls: [], t: e.t });
    } else if (/Content Security Policy|Refused to (load|execute|connect|frame)/i.test(text)) {
      add({ rule: 'csp', title: 'The Content Security Policy blocked something', confidence: 'measured', evidence: [text.split('\n')[0] as string], confirm: 'Add the blocked source to the right CSP directive, or stop loading it.', calls: [], t: e.t });
    } else if (/Mixed Content/i.test(text)) {
      add({ rule: 'mixed-content', title: 'An http:// resource was blocked on an https:// page', confidence: 'measured', evidence: [text.split('\n')[0] as string], confirm: 'Load it over https.', calls: [], t: e.t });
    } else if (/Maximum update depth|Too many re-renders|Maximum call stack size/i.test(text)) {
      add({ rule: 'render-loop', title: 'A render or recursion loop', confidence: 'measured', evidence: [text.split('\n')[0] as string, ...(e.stack[0] ? [`At: ${e.stack[0]}`] : [])], confirm: 'Check effects and setState calls at the first stack frame for a missing dependency or condition.', calls: [], t: e.t });
    }
  }

  // Loops: one endpoint hit 10+ times within 5 s.
  const byKey = new Map<string, NetCall[]>();
  for (const c of calls) {
    if (!['XHR', 'Fetch'].includes(c.type)) continue;
    const k = `${c.method} ${path(c.url)}`;
    (byKey.get(k) ?? byKey.set(k, []).get(k))?.push(c);
  }
  for (const [k, list] of byKey) {
    for (let i = 0; i + 9 < list.length; i++) {
      const a = list[i] as NetCall;
      const b = list[i + 9] as NetCall;
      if (b.startedAt - a.startedAt <= 5000) {
        add({
          rule: 'request-loop',
          title: `${k} was called ${list.length} times, 10 within ${((b.startedAt - a.startedAt) / 1000).toFixed(1)} s`,
          confidence: 'likely',
          evidence: [`Calls ${list.slice(0, 12).map((c) => `#${c.seq}`).join(', ')}${list.length > 12 ? ', ...' : ''}`],
          confirm: 'Check the effect or listener that sends it for a dependency that changes on every render.',
          calls: list.slice(0, 12).map((c) => c.seq),
          t: a.startedAt,
        });
        break;
      }
    }
  }

  // Any other uncaught exception.
  for (const e of errors) {
    if (e.kind !== 'exception') continue;
    if (causes.some((c) => c.evidence.some((x) => x.includes(e.text.split('\n')[0] as string)))) continue;
    add({
      rule: 'exception',
      title: `Uncaught ${e.text.split(':')[0]?.slice(0, 40) ?? 'error'}`,
      confidence: 'possible',
      evidence: [e.text.split('\n')[0] as string, ...(e.stack[0] ? [`At: ${e.stack[0]}`] : [])],
      confirm: 'Open the first stack frame in your source (source maps resolve it in DevTools) and read the line.',
      calls: [],
      t: e.t,
    });
  }

  if (causes.length === 0 && marks.length > 0) {
    add({
      rule: 'no-signal',
      title: 'No error, failed call or warning was recorded around the bug mark',
      confidence: 'possible',
      evidence: marks.map((m) => `Bug marked${m.note ? `: "${m.note}"` : ''}`),
      confirm: 'The bug is likely in rendering or logic, not the network. Compare the UI changes listed around the mark with what you expected to see.',
      calls: [],
      t: marks[0]?.t ?? 0,
    });
  }

  // De-duplicate by rule + title, keep the earliest; rank.
  const seen = new Set<string>();
  return causes
    .sort((a, b) => a.t - b.t)
    .filter((c) => {
      const k = `${c.rule}|${c.title}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => b.score - a.score || a.t - b.t);
}
