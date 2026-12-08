import type { NetScope } from './types';

/**
 * The Network mode filter (pure). Typed once in the prompt card:
 *
 *   api graphql        any of the words appears in the URL
 *   -analytics         drop URLs that contain the word
 *   /\/v\d+\/orders/   a regular expression over the URL
 *   method:POST        only that method
 *   type:xhr           only that resource type (xhr, fetch, doc, ws, ...)
 *   status:4xx         only those statuses (applied when the response lands)
 *
 * An empty filter records everything. Matching is case-insensitive.
 */

export interface ParsedFilter {
  include: string[];
  exclude: string[];
  regexes: RegExp[];
  methods: string[];
  types: string[];
  statuses: string[];
  /** Human summary for the MD and the HUD. */
  summary: string;
}

const TYPE_ALIASES: Record<string, string> = {
  xhr: 'xhr',
  fetch: 'fetch',
  doc: 'document',
  document: 'document',
  js: 'script',
  script: 'script',
  css: 'stylesheet',
  stylesheet: 'stylesheet',
  img: 'image',
  image: 'image',
  font: 'font',
  media: 'media',
  ws: 'websocket',
  websocket: 'websocket',
  sse: 'eventsource',
  eventsource: 'eventsource',
  beacon: 'ping',
  ping: 'ping',
};

export const API_TYPES = new Set(['xhr', 'fetch', 'websocket', 'eventsource', 'ping', 'preflight', 'other']);

export function parseFilter(raw: string): ParsedFilter {
  const out: ParsedFilter = { include: [], exclude: [], regexes: [], methods: [], types: [], statuses: [], summary: '' };
  const tokens = raw.match(/\/(?:\\.|[^/])+\/[a-z]*|\S+/g) ?? [];
  for (const token of tokens) {
    const re = /^\/((?:\\.|[^/])+)\/([a-z]*)$/.exec(token);
    if (re !== null && re[1] !== undefined) {
      try {
        out.regexes.push(new RegExp(re[1], (re[2] ?? '').includes('i') ? re[2] : `${re[2] ?? ''}i`));
        continue;
      } catch {
        // not a valid regex: treat it as text
      }
    }
    const kv = /^(method|type|status):(.+)$/i.exec(token);
    if (kv !== null && kv[1] !== undefined && kv[2] !== undefined) {
      const key = kv[1].toLowerCase();
      for (const value of kv[2].split(',')) {
        const v = value.trim().toLowerCase();
        if (v === '') continue;
        if (key === 'method') out.methods.push(v.toUpperCase());
        if (key === 'type') out.types.push(TYPE_ALIASES[v] ?? v);
        if (key === 'status') out.statuses.push(v);
      }
      continue;
    }
    if (token.startsWith('-') && token.length > 1) out.exclude.push(token.slice(1).toLowerCase());
    else out.include.push(token.toLowerCase());
  }
  const parts: string[] = [];
  if (out.include.length > 0) parts.push(`URL contains ${out.include.map((t) => `"${t}"`).join(' or ')}`);
  if (out.regexes.length > 0) parts.push(`URL matches ${out.regexes.map((r) => `/${r.source}/`).join(' or ')}`);
  if (out.exclude.length > 0) parts.push(`URL does not contain ${out.exclude.map((t) => `"${t}"`).join(', ')}`);
  if (out.methods.length > 0) parts.push(`method ${out.methods.join('/')}`);
  if (out.types.length > 0) parts.push(`type ${out.types.join('/')}`);
  if (out.statuses.length > 0) parts.push(`status ${out.statuses.join('/')}`);
  out.summary = parts.length > 0 ? parts.join('; ') : 'none (every request)';
  return out;
}

/** Request-time test: URL, method and type are known. */
export function matchesRequest(
  filter: ParsedFilter,
  scope: NetScope,
  req: { url: string; method: string; type: string },
): boolean {
  const type = req.type.toLowerCase();
  if (scope === 'api' && !API_TYPES.has(type)) return false;
  const url = req.url.toLowerCase();
  if (filter.exclude.some((t) => url.includes(t))) return false;
  if (filter.methods.length > 0 && !filter.methods.includes(req.method.toUpperCase())) return false;
  if (filter.types.length > 0 && !filter.types.includes(type)) return false;
  const hasPositive = filter.include.length > 0 || filter.regexes.length > 0;
  if (!hasPositive) return true;
  return filter.include.some((t) => url.includes(t)) || filter.regexes.some((r) => r.test(req.url));
}

/** Response-time test for status: filters. */
export function matchesStatus(filter: ParsedFilter, status: number | null): boolean {
  if (filter.statuses.length === 0) return true;
  if (status === null) return false;
  const s = String(status);
  return filter.statuses.some((p) => {
    if (/^\dxx$/.test(p)) return s[0] === p[0];
    return s === p;
  });
}
