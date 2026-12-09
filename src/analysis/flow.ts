import { fingerprint } from '../netmode/headers';
import type { NetCall } from '../netmode/types';

/**
 * Auth and value flow (pure, v1.0).
 *
 *   auth chains   where a credential comes from (a Set-Cookie, a field in
 *                 a login response) and which later calls send it. Values
 *                 are never printed: secrets are followed by fingerprint
 *                 (the same 6-hex hash the masked headers carry).
 *   data deps     a value one response returned that a later request
 *                 sent back (an id, a cursor, a CSRF token in a body):
 *                 "call #3 needs #2 first".
 */

export interface AuthFlow {
  fp: string;
  /** "Authorization (Bearer)", "Cookie sid", "x-csrf-token" */
  carrier: string;
  source: { seq: number; where: string } | null;
  usedBy: number[];
}

export interface DataDep {
  from: number;
  field: string;
  to: number;
  where: string;
  value: string;
}

const SECRET_HEADERS = /^(authorization|proxy-authorization|cookie|x-api-key|api-key|x-auth-token|x-access-token|x-csrf-token|x-xsrf-token|x-amz-security-token)$/i;

/** Credentials a request carries: carrier + fingerprint (pure). */
export function requestSecrets(call: NetCall): { carrier: string; fp: string }[] {
  const out: { carrier: string; fp: string }[] = [];
  for (const [k, v] of call.requestHeaders) {
    const lk = k.toLowerCase();
    if (!SECRET_HEADERS.test(lk)) continue;
    if (lk === 'cookie') {
      for (const part of v.split(';')) {
        const i = part.indexOf('=');
        if (i < 0) continue;
        const name = part.slice(0, i).trim();
        const val = part.slice(i + 1).trim();
        const m = /<withheld #([0-9a-f]{6})>/.exec(val);
        out.push({ carrier: `Cookie ${name}`, fp: m ? (m[1] as string) : fingerprint(val) });
      }
      continue;
    }
    const m = /#([0-9a-f]{6})>$/.exec(v);
    const scheme = /^(Bearer|Basic|Token|Digest)\s/i.exec(v)?.[1];
    const raw = scheme ? v.slice(scheme.length).trim() : v;
    out.push({ carrier: scheme ? `${k} (${scheme})` : k, fp: m ? (m[1] as string) : fingerprint(raw) });
  }
  return out;
}

function responseSecretSources(call: NetCall): { fp: string; where: string }[] {
  const out: { fp: string; where: string }[] = [];
  for (const [k, v] of call.responseHeaders) {
    if (k.toLowerCase() !== 'set-cookie') continue;
    const pair = v.split(';')[0] ?? '';
    const i = pair.indexOf('=');
    if (i < 0) continue;
    const name = pair.slice(0, i).trim();
    const val = pair.slice(i + 1).trim();
    const m = /<withheld #([0-9a-f]{6})>/.exec(val);
    out.push({ fp: m ? (m[1] as string) : fingerprint(val), where: `Set-Cookie ${name}` });
  }
  for (const { path, value } of jsonStrings(call.responseBody, 16)) out.push({ fp: fingerprint(value), where: `response body ${path}` });
  return out;
}

/** String leaves of a JSON body with their paths (pure, capped). */
export function jsonStrings(body: string | null, minLen = 4, cap = 400): { path: string; value: string }[] {
  if (!body) return [];
  const t = body.trimStart();
  if (!t.startsWith('{') && !t.startsWith('[')) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  const out: { path: string; value: string }[] = [];
  const walk = (v: unknown, path: string, depth: number): void => {
    if (out.length >= cap || depth > 10) return;
    if (typeof v === 'string') {
      if (v.length >= minLen && v.length <= 4096) out.push({ path, value: v });
    } else if (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) >= 1000) {
      if (minLen <= 4) out.push({ path, value: String(v) });
    } else if (Array.isArray(v)) {
      v.slice(0, 30).forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1));
    } else if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k, depth + 1);
    }
  };
  walk(parsed, '', 0);
  return out;
}

export function authFlows(calls: NetCall[]): AuthFlow[] {
  const ordered = [...calls].sort((a, b) => a.seq - b.seq);
  const flows = new Map<string, AuthFlow>();
  const sources = new Map<string, { seq: number; where: string }>();
  for (const call of ordered) {
    for (const s of requestSecrets(call)) {
      const id = `${s.carrier}|${s.fp}`;
      let f = flows.get(id);
      if (!f) {
        f = { fp: s.fp, carrier: s.carrier, source: sources.get(s.fp) ?? null, usedBy: [] };
        flows.set(id, f);
      }
      f.usedBy.push(call.seq);
    }
    for (const src of responseSecretSources(call)) if (!sources.has(src.fp)) sources.set(src.fp, { seq: call.seq, where: src.where });
  }
  return [...flows.values()].sort((a, b) => b.usedBy.length - a.usedBy.length);
}

function isTrivial(v: string): boolean {
  return /^(true|false|null|ok|success|error|en|us|default|none|[a-z]{1,4})$/i.test(v) || v.length < 4;
}

export function dataDeps(calls: NetCall[], cap = 60): DataDep[] {
  const ordered = [...calls].sort((a, b) => a.seq - b.seq);
  const produced: { seq: number; path: string; value: string }[] = [];
  const deps: DataDep[] = [];
  const seen = new Set<string>();
  for (const call of ordered) {
    if (deps.length >= cap) break;
    let url = '';
    try {
      const u = new URL(call.url);
      url = decodeURIComponent(`${u.pathname}${u.search}`);
    } catch {
      url = call.url;
    }
    const body = call.requestBody ?? '';
    for (const p of produced) {
      if (p.seq === call.seq) continue;
      const inUrl = url.includes(p.value);
      const inBody = !inUrl && body.includes(p.value);
      if (!inUrl && !inBody) continue;
      const id = `${p.seq}>${call.seq}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const shown = p.value.length > 40 ? `${p.value.slice(0, 37)}...` : p.value;
      deps.push({ from: p.seq, field: p.path || '(body)', to: call.seq, where: inUrl ? 'URL' : 'request body', value: shown });
      if (deps.length >= cap) break;
    }
    for (const s of jsonStrings(call.responseBody, 4, 300)) {
      if (isTrivial(s.value) || /\s/.test(s.value) || s.value.length > 200) continue;
      produced.push({ seq: call.seq, path: s.path, value: s.value });
    }
    if (produced.length > 5000) produced.splice(0, produced.length - 5000);
  }
  return deps;
}
