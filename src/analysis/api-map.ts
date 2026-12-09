import type { NetCall } from '../netmode/types';
import { inferFromBodies, type Schema } from './schema';
import { decodeGraphql, type GraphqlOp } from './graphql';

/**
 * API map (pure, v1.0): group calls into endpoints.
 *
 * /users/123 and /users/456 are one endpoint, /users/{id}. Segments are
 * templated by shape (numbers, UUIDs, hashes, long tokens), never by
 * guessing at names. GraphQL calls to one URL are split per operation,
 * because "POST /graphql x40" says nothing.
 */

export interface ParamInfo {
  name: string;
  /** Up to 5 distinct example values (masked when they look secret). */
  examples: string[];
  /** In how many of this endpoint's calls the parameter appeared. */
  seen: number;
}

export interface Endpoint {
  key: string;
  method: string;
  /** scheme://host, or '' for the page's own origin. */
  origin: string;
  template: string;
  /** "query getUser" for GraphQL operations. */
  operation: GraphqlOp | null;
  seqs: number[];
  statuses: Record<string, number>;
  types: string[];
  contentTypes: string[];
  query: ParamInfo[];
  /** Top-level fields of JSON / form request bodies. */
  bodyFields: ParamInfo[];
  pathParams: { name: string; examples: string[] }[];
  requestSchema: Schema | null;
  responseSchema: Schema | null;
  avgMs: number | null;
  maxMs: number | null;
  failures: number;
  /** Auth hints seen on requests: header names, not values. */
  auth: string[];
  /** A recorded example (seq of the first successful call). */
  exampleSeq: number | null;
}

const API_TYPES = new Set(['XHR', 'Fetch', 'EventSource', 'WebSocket', 'Other', 'Ping', 'Preflight']);

export function isApiCall(call: NetCall): boolean {
  if (API_TYPES.has(call.type)) return true;
  const m = (call.mimeType ?? '').toLowerCase();
  return m.includes('json') || m.includes('graphql') || m.includes('grpc') || m.includes('protobuf');
}

/** Classify one path segment: a literal, or a parameter placeholder. */
export function segmentKind(seg: string): string | null {
  if (seg === '') return null;
  if (/^\d+$/.test(seg)) return 'id';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return 'uuid';
  if (/^[0-9a-f]{16,}$/i.test(seg)) return 'hash';
  if (/^[A-Za-z0-9_-]{20,}$/.test(seg) && /\d/.test(seg) && /[A-Za-z]/.test(seg)) return 'token';
  if (/^\d{4}-\d{2}-\d{2}/.test(seg)) return 'date';
  if (/^[a-z0-9]+(?:-[a-z0-9]+){3,}$/.test(seg) && /\d/.test(seg)) return 'slug';
  if (/^[A-Z0-9]{8,}$/.test(seg) && /\d/.test(seg)) return 'code';
  return null;
}

export function templatePath(pathname: string): { template: string; params: { name: string; value: string }[] } {
  const params: { name: string; value: string }[] = [];
  const counts: Record<string, number> = {};
  const parts = pathname.split('/').map((seg) => {
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      // keep raw
    }
    const kind = segmentKind(decoded);
    if (kind === null) return seg;
    counts[kind] = (counts[kind] ?? 0) + 1;
    const name = counts[kind] === 1 ? kind : `${kind}${counts[kind]}`;
    params.push({ name, value: decoded });
    return `{${name}}`;
  });
  return { template: parts.join('/') || '/', params };
}

function addParam(list: ParamInfo[], name: string, value: string): void {
  let p = list.find((x) => x.name === name);
  if (!p) {
    p = { name, examples: [], seen: 0 };
    list.push(p);
  }
  p.seen += 1;
  const v = maskIfSecret(name, value);
  if (p.examples.length < 5 && !p.examples.includes(v)) p.examples.push(v);
}

const SECRET_NAME = /pass|pwd|secret|token|auth|key|session|sig|otp|cvv|card/i;

export function maskIfSecret(name: string, value: string): string {
  const v = value.length > 120 ? `${value.slice(0, 117)}...` : value;
  if (SECRET_NAME.test(name) && value.length > 0) return `<withheld: ${value.length} chars>`;
  if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./.test(value)) return `<JWT withheld: ${value.length} chars>`;
  return v;
}

function bodyFieldsOf(body: string | null): [string, string][] {
  if (!body) return [];
  const t = body.trim();
  if (t.startsWith('{')) {
    try {
      const o = JSON.parse(t) as Record<string, unknown>;
      return Object.entries(o)
        .slice(0, 60)
        .map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)?.slice(0, 120) ?? String(v)]);
    } catch {
      return [];
    }
  }
  if (/^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(t)) {
    return t.split('&').map((pair) => {
      const [k = '', v = ''] = pair.split('=');
      const dec = (x: string): string => {
        try {
          return decodeURIComponent(x.replace(/\+/g, ' '));
        } catch {
          return x;
        }
      };
      return [dec(k), dec(v)];
    });
  }
  return [];
}

function headerNames(call: NetCall): string[] {
  const out: string[] = [];
  for (const [k] of call.requestHeaders) {
    const l = k.toLowerCase();
    if (l === 'authorization' || l === 'cookie' || l.includes('token') || l.includes('api-key') || l.includes('csrf') || l.includes('xsrf'))
      out.push(k);
  }
  return out;
}

export function endpointKey(call: NetCall, pageOrigin: string): { key: string; origin: string; template: string; op: GraphqlOp | null; params: { name: string; value: string }[] } {
  let u: URL;
  try {
    u = new URL(call.url);
  } catch {
    return { key: `${call.method} ${call.url}`, origin: '', template: call.url, op: null, params: [] };
  }
  const { template, params } = templatePath(u.pathname);
  const origin = u.origin === pageOrigin ? '' : u.origin;
  const op = decodeGraphql(call);
  const opKey = op ? ` ${op.type} ${op.name}` : '';
  return { key: `${call.method} ${origin}${template}${opKey}`, origin, template, op, params };
}

/** Group calls into endpoints, most-called first (pure). */
export function buildApiMap(calls: NetCall[], pageUrl: string, onlyApi = true): Endpoint[] {
  let pageOrigin = '';
  try {
    pageOrigin = new URL(pageUrl).origin;
  } catch {
    // keep ''
  }
  const map = new Map<string, Endpoint>();
  const reqBodies = new Map<string, string[]>();
  const resBodies = new Map<string, string[]>();
  for (const call of calls) {
    if (onlyApi && !isApiCall(call)) continue;
    const k = endpointKey(call, pageOrigin);
    let ep = map.get(k.key);
    if (!ep) {
      ep = {
        key: k.key,
        method: call.method,
        origin: k.origin,
        template: k.template,
        operation: k.op,
        seqs: [],
        statuses: {},
        types: [],
        contentTypes: [],
        query: [],
        bodyFields: [],
        pathParams: [],
        requestSchema: null,
        responseSchema: null,
        avgMs: null,
        maxMs: null,
        failures: 0,
        auth: [],
        exampleSeq: null,
      };
      map.set(k.key, ep);
    }
    ep.seqs.push(call.seq);
    const st = call.failed !== null ? 'failed' : String(call.status ?? 'pending');
    ep.statuses[st] = (ep.statuses[st] ?? 0) + 1;
    if (call.failed !== null || (call.status !== null && call.status >= 400)) ep.failures += 1;
    if (!ep.types.includes(call.type)) ep.types.push(call.type);
    if (call.mimeType && !ep.contentTypes.includes(call.mimeType)) ep.contentTypes.push(call.mimeType);
    for (const p of k.params) {
      let pp = ep.pathParams.find((x) => x.name === p.name);
      if (!pp) {
        pp = { name: p.name, examples: [] };
        ep.pathParams.push(pp);
      }
      if (pp.examples.length < 5 && !pp.examples.includes(p.value)) pp.examples.push(p.value);
    }
    try {
      for (const [qk, qv] of new URL(call.url).searchParams) {
        if (k.op && (qk === 'query' || qk === 'variables' || qk === 'extensions' || qk === 'operationName')) continue;
        addParam(ep.query, qk, qv);
      }
    } catch {
      // no query
    }
    if (!k.op) for (const [bk, bv] of bodyFieldsOf(call.requestBody)) addParam(ep.bodyFields, bk, bv);
    for (const h of headerNames(call)) if (!ep.auth.includes(h)) ep.auth.push(h);
    if (call.durationMs !== null) {
      const n = ep.seqs.length;
      ep.avgMs = ep.avgMs === null ? call.durationMs : (ep.avgMs * (n - 1) + call.durationMs) / n;
      ep.maxMs = Math.max(ep.maxMs ?? 0, call.durationMs);
    }
    if (ep.exampleSeq === null && call.status !== null && call.status < 400 && call.responseBody !== null) ep.exampleSeq = call.seq;
    const reqBody = k.op ? JSON.stringify(k.op.variables ?? {}) : call.requestBody;
    if (reqBody) (reqBodies.get(k.key) ?? reqBodies.set(k.key, []).get(k.key))?.push(reqBody);
    if (call.responseBody && (call.status === null || call.status < 400))
      (resBodies.get(k.key) ?? resBodies.set(k.key, []).get(k.key))?.push(call.responseBody);
  }
  for (const ep of map.values()) {
    ep.requestSchema = inferFromBodies((reqBodies.get(ep.key) ?? []).slice(0, 40));
    ep.responseSchema = inferFromBodies((resBodies.get(ep.key) ?? []).slice(0, 40));
  }
  return [...map.values()].sort((a, b) => b.seqs.length - a.seqs.length || (a.seqs[0] ?? 0) - (b.seqs[0] ?? 0));
}

export function endpointLabel(ep: Endpoint): string {
  const base = `${ep.method} ${ep.origin ? ep.origin.replace(/^https?:\/\//, '') : ''}${ep.template}`;
  return ep.operation ? `${base} (${ep.operation.type} ${ep.operation.name})` : base;
}
