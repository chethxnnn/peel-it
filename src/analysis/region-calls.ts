import type { NetCall } from '../netmode/types';
import type { RecordedCall } from '../shared/evidence';

/**
 * v1.2: a region capture made on a tab that has (or just had) a Peel It
 * recording takes its network section from that recording: method,
 * status, payload and response, not just resource timing. Calls whose
 * response holds the words and numbers shown in the region come first;
 * those are the calls that fed it.
 */

const API_TYPES = new Set(['XHR', 'Fetch', 'EventSource', 'Other']);
const REQ_CAP = 600;
const RES_CAP = 1200;
const MAX_CALLS = 12;

/** Distinctive tokens from the region's text: words and numbers of 4+ characters. */
export function regionTokens(text: string, max = 200): string[] {
  const stop = new Set(['this', 'that', 'with', 'from', 'your', 'have', 'will', 'true', 'false', 'null', 'button', 'class', 'div', 'span']);
  const seen = new Set<string>();
  for (const m of text.matchAll(/"([^"]{4,60})"|([A-Za-z0-9][A-Za-z0-9._\-/]{3,40})/g)) {
    const t = (m[1] ?? m[2] ?? '').trim();
    if (t.length < 4 || stop.has(t.toLowerCase())) continue;
    seen.add(t);
    if (seen.size >= max) break;
  }
  return [...seen];
}

function cap(text: string | null, n: number): string | null {
  if (text === null || text === '') return null;
  return text.length > n ? `${text.slice(0, n)}… (${text.length - n} more characters)` : text;
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

export function pickRegionCalls(calls: NetCall[], regionText: string): RecordedCall[] {
  const tokens = regionTokens(regionText);
  const api = calls.filter((c) => API_TYPES.has(c.type) || /json|xml/i.test(c.mimeType ?? ''));
  const scored = api.map((c) => {
    const body = c.responseBase64 ? '' : (c.responseBody ?? '');
    const hits = tokens.filter((t) => body.includes(t));
    return { c, hits };
  });
  scored.sort((a, b) => b.hits.length - a.hits.length || b.c.startedAt - a.c.startedAt);
  return scored.slice(0, MAX_CALLS).map(({ c, hits }) => ({
    seq: c.seq,
    at: c.startedAt,
    method: c.method,
    url: pathOf(c.url),
    status: c.status,
    failed: c.failed,
    ms: c.durationMs,
    type: c.type,
    mimeType: c.mimeType,
    requestBody: cap(c.requestBody, REQ_CAP),
    responseBody: c.responseBase64 ? '(binary, not inlined)' : cap(c.responseBody, RES_CAP),
    matched: hits.slice(0, 6),
  }));
}

export function renderRegionCalls(calls: RecordedCall[], from: string): string {
  const lines = [
    `**Recorded calls** (from the Peel It recording on this tab, ${from}). These are real calls with method, status and bodies; calls whose response contains text shown in this region come first.`,
    '',
    '| # | Method | URL | Status | ms | Shown in region |',
    '|---|---|---|---|---|---|',
  ];
  for (const c of calls) {
    const status = c.failed ? `failed: ${c.failed}` : String(c.status ?? '-');
    const shown = c.matched.length > 0 ? c.matched.map((m) => `\`${m.replace(/[|`]/g, ' ')}\``).join(', ') : '-';
    lines.push(`| ${c.seq} | ${c.method} | \`${c.url.replace(/\|/g, '%7C')}\` | ${status} | ${c.ms ?? '-'} | ${shown} |`);
  }
  for (const c of calls) {
    if (c.requestBody === null && c.responseBody === null) continue;
    lines.push('', `#### #${c.seq} ${c.method} ${c.url}`);
    if (c.requestBody !== null) lines.push('Request body:', '```', c.requestBody, '```');
    if (c.responseBody !== null) lines.push(`Response (${c.mimeType ?? 'unknown type'}):`, '```', c.responseBody, '```');
  }
  return lines.join('\n');
}
