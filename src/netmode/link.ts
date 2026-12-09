import type { NetCall, NetInteraction, NetUiChange } from './types';

/**
 * Tie each call to the UI (pure, unit tested):
 *
 *   trigger    the user interaction that most likely caused the call:
 *              the latest one in the TRIGGER_WINDOW before the call
 *              started, on the same page. Otherwise the call is page
 *              load, a redirect/navigation, or background (timer,
 *              polling, analytics) - the initiator says which script.
 *   rendered   the parts of the page whose new content contains values
 *              from the response body, shortly after it arrived. This
 *              is content evidence, not timing alone: a JSON value like
 *              "Blue running shoes" showing up in a changed card is how
 *              the file proves which UI displays which call.
 */

export const TRIGGER_WINDOW_MS = 3000;
export const RENDER_WINDOW_MS = 3000;
const MAX_VALUES = 400;

export interface CallLink {
  /** Index into the interactions array, or null. */
  trigger: number | null;
  triggerReason: string;
  /**
   * v1.0: how sure the trigger is.
   *   measured  the call was sent synchronously while the page handled
   *             the action (no async hop in its stack, <= 150 ms later)
   *   inferred  the action is the latest one in the window, reached
   *             through an async hop (await, Promise.then, a debounce)
   *   none      no trigger
   */
  confidence: 'measured' | 'inferred' | 'none';
  rendered: { ui: number; matched: string[] }[];
  /** UI that changed right after, with no content match (weaker). */
  changedAfter: number[];
}

/** Distinctive string values from a JSON or text body. */
export function bodyValues(body: string | null, mimeType: string | null): string[] {
  if (body === null || body.length === 0) return [];
  const values = new Set<string>();
  const add = (v: string): void => {
    const t = v.replace(/\s+/g, ' ').trim();
    if (t.length < 3 || t.length > 120) return;
    if (/^(true|false|null|undefined)$/i.test(t)) return;
    if (/^https?:\/\//.test(t) && t.length > 60) return;
    if (/^[\d.:-]{1,4}$/.test(t)) return; // tiny numbers match everywhere
    values.add(t);
  };
  const trimmed = body.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || (mimeType ?? '').includes('json')) {
    try {
      const walk = (v: unknown, depth: number): void => {
        if (values.size >= MAX_VALUES || depth > 12) return;
        if (typeof v === 'string') add(v);
        else if (typeof v === 'number' && Math.abs(v) >= 100) add(String(v));
        else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
        else if (v !== null && typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1);
      };
      walk(JSON.parse(body), 0);
      return [...values];
    } catch {
      // not JSON after all: fall through to text
    }
  }
  if ((mimeType ?? '').includes('html') || /^\s*</.test(body)) {
    const text = body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, '\n');
    for (const line of text.split('\n')) {
      if (values.size >= MAX_VALUES) break;
      const l = line.trim();
      if (l.length >= 6) add(l.slice(0, 80));
    }
  }
  return [...values];
}

function sameDocument(a: string, b: string): boolean {
  return a.split('#')[0] === b.split('#')[0];
}

export function linkCalls(
  calls: NetCall[],
  interactions: NetInteraction[],
  ui: NetUiChange[],
): CallLink[] {
  return calls.map((call) => {
    // -- trigger ----------------------------------------------------
    let trigger: number | null = null;
    for (let i = interactions.length - 1; i >= 0; i--) {
      const it = interactions[i];
      if (it === undefined) continue;
      if (it.t > call.startedAt + 50) continue;
      if (call.startedAt - it.t > TRIGGER_WINDOW_MS) break;
      if (it.kind === 'navigate') break;
      // A page navigation is the user's doing only right after a link
      // click, a submit or Enter; otherwise it came from the address
      // bar, a redirect or script.
      if (call.type === 'Document') {
        const isLinkish =
          it.kind === 'submit' ||
          it.kind === 'key' ||
          (it.kind === 'click' && /^(a|button|input)\b/.test(it.target?.label ?? ''));
        if (!isLinkish || call.startedAt - it.t > 1000) break;
      }
      trigger = i;
      break;
    }
    // v1.0: a call sent from a repeating timer is polling, not the
    // user's click, however close in time it lands.
    const chain = call.initiator?.asyncChain ?? [];
    const polling = chain.some((d) => /setInterval/i.test(d));
    const timer = chain.some((d) => /setTimeout|requestAnimationFrame|requestIdleCallback/i.test(d));
    if (polling) trigger = null;
    let confidence: CallLink['confidence'] = 'none';
    if (trigger !== null) {
      const it = interactions[trigger];
      const delta = it ? call.startedAt - it.t : Infinity;
      const sync = call.initiator !== null && call.initiator.type === 'script' && chain.length === 0;
      confidence = sync && delta <= 150 ? 'measured' : 'inferred';
      if (call.type === 'Document' && delta <= 400) confidence = 'measured';
    }
    let triggerReason: string;
    if (trigger !== null)
      triggerReason =
        confidence === 'measured'
          ? 'user interaction (measured: sent while the page handled it)'
          : timer
            ? 'user interaction (inferred: sent after a timer, such as a debounce)'
            : 'user interaction (inferred: latest action before the call)';
    else if (polling) triggerReason = 'repeating timer (setInterval polling)';
    else if (call.type === 'Document') triggerReason = 'page navigation';
    else if (call.initiator?.type === 'parser') triggerReason = 'page load (HTML parser)';
    else if (call.initiator?.type === 'preflight') triggerReason = 'CORS preflight';
    else if (call.initiator?.type === 'script') triggerReason = 'script (timer, polling, lazy load or analytics)';
    else triggerReason = call.initiator?.type ?? 'unknown';

    // -- rendered ---------------------------------------------------
    const rendered: CallLink['rendered'] = [];
    const changedAfter: number[] = [];
    const end = call.endedAt ?? call.startedAt;
    const values = bodyValues(call.responseBody, call.mimeType);
    ui.forEach((change, idx) => {
      // A document is the whole page; matching its text against later
      // widget updates says nothing.
      if (call.type === 'Document') return;
      if (change.t < end - 100 || change.t > end + RENDER_WINDOW_MS) return;
      if (!sameDocument(change.pageUrl, call.pageUrl) && call.type !== 'Document') return;
      const matched: string[] = [];
      for (const v of values) {
        if (change.text.includes(v)) {
          matched.push(v);
          if (matched.length >= 6) break;
        }
      }
      if (matched.length > 0) rendered.push({ ui: idx, matched });
      else if (trigger !== null && change.t - end < 800 && changedAfter.length < 3) changedAfter.push(idx);
    });
    rendered.sort((a, b) => b.matched.length - a.matched.length);
    return { trigger, triggerReason, confidence, rendered: rendered.slice(0, 4), changedAfter };
  });
}
