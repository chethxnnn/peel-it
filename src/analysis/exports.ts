import type { NetCall, NetInteraction, NetSessionMeta } from '../netmode/types';
import { buildApiMap, endpointLabel, type Endpoint } from './api-map';
import { pascal, toJsonSchema, toTypeScript, toZod } from './schema';

/**
 * Standard exports built from a recording (pure, v1.0):
 *   HAR 1.2, OpenAPI 3.1, cURL / fetch per call, a Postman v2.1
 *   collection, TypeScript + Zod types, and a Playwright repro test.
 * Masked header values stay masked in every format.
 */

// -- HAR ----------------------------------------------------------------

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function queryPairs(url: string): { name: string; value: string }[] {
  try {
    return [...new URL(url).searchParams].map(([name, value]) => ({ name, value }));
  } catch {
    return [];
  }
}

function header(headers: [string, string][], name: string): string | null {
  return headers.find(([k]) => k.toLowerCase() === name)?.[1] ?? null;
}

export function toHar(meta: NetSessionMeta, calls: NetCall[]): string {
  const entries = calls.map((c) => {
    const t = c.timing;
    const blocked = t && typeof t['dnsStart'] === 'number' && t['dnsStart'] >= 0 ? t['dnsStart'] : -1;
    const dns = t && t['dnsStart'] !== undefined && (t['dnsStart'] as number) >= 0 ? (t['dnsEnd'] as number) - (t['dnsStart'] as number) : -1;
    const connect =
      t && t['connectStart'] !== undefined && (t['connectStart'] as number) >= 0 ? (t['connectEnd'] as number) - (t['connectStart'] as number) : -1;
    const ssl = t && t['sslStart'] !== undefined && (t['sslStart'] as number) >= 0 ? (t['sslEnd'] as number) - (t['sslStart'] as number) : -1;
    const send = t ? Math.max(0, (t['sendEnd'] ?? 0) - (t['sendStart'] ?? 0)) : 0;
    const wait = t ? Math.max(0, (t['receiveHeadersEnd'] ?? 0) - (t['sendEnd'] ?? 0)) : (c.durationMs ?? 0);
    const receive = t ? Math.max(0, t['contentDownload'] ?? 0) : 0;
    const mime = c.mimeType ?? header(c.responseHeaders, 'content-type') ?? 'application/octet-stream';
    const reqType = header(c.requestHeaders, 'content-type') ?? 'application/octet-stream';
    return {
      startedDateTime: iso(c.startedAt),
      time: c.durationMs ?? 0,
      request: {
        method: c.method,
        url: c.url,
        httpVersion: c.protocol ?? 'HTTP/1.1',
        cookies: [],
        headers: c.requestHeaders.map(([name, value]) => ({ name, value })),
        queryString: queryPairs(c.url),
        ...(c.requestBody !== null ? { postData: { mimeType: reqType, text: c.requestBody } } : {}),
        headersSize: -1,
        bodySize: c.requestBody?.length ?? 0,
      },
      response: {
        status: c.status ?? 0,
        statusText: c.failed ?? c.statusText,
        httpVersion: c.protocol ?? 'HTTP/1.1',
        cookies: [],
        headers: c.responseHeaders.map(([name, value]) => ({ name, value })),
        content: {
          size: c.decodedBytes ?? c.responseBody?.length ?? 0,
          mimeType: mime,
          ...(c.responseBody !== null ? { text: c.responseBody } : {}),
          ...(c.responseBase64 ? { encoding: 'base64' } : {}),
          ...(c.responseNote ? { comment: c.responseNote } : {}),
        },
        redirectURL: c.redirects.at(-1)?.location ?? '',
        headersSize: -1,
        bodySize: c.encodedBytes ?? -1,
      },
      cache: {},
      timings: { blocked, dns, connect, ssl, send, wait, receive },
      serverIPAddress: c.remoteAddress?.replace(/:\d+$/, '') ?? '',
      _resourceType: c.type.toLowerCase(),
      _initiator: c.initiator ? { type: c.initiator.type, url: c.initiator.url, lineNumber: c.initiator.line } : undefined,
      ...(c.wsFrames
        ? {
            _webSocketMessages: c.wsFrames.map((f) => ({ type: f.dir === 'sent' ? 'send' : 'receive', time: f.t / 1000, opcode: f.opcode, data: f.data })),
          }
        : {}),
    };
  });
  const har = {
    log: {
      version: '1.2',
      creator: { name: 'Peel It', version: chromeVersion() },
      browser: { name: 'Chrome', version: '' },
      pages: [{ startedDateTime: meta.startedAt, id: 'page_1', title: meta.title || meta.pageUrl, pageTimings: {} }],
      entries: entries.map((e) => ({ pageref: 'page_1', ...e })),
      comment: meta.options.includeSecrets
        ? 'Recorded by Peel It with cookie and auth values kept.'
        : 'Recorded by Peel It. Cookie and auth header values are withheld (names and a fingerprint kept).',
    },
  };
  return JSON.stringify(har, null, 2);
}

function chromeVersion(): string {
  try {
    return chrome.runtime.getManifest().version;
  } catch {
    return '1.0.0';
  }
}

// -- OpenAPI --------------------------------------------------------------

function openapiPath(ep: Endpoint): string {
  return ep.template.replace(/\{([^}]+)\}/g, (_, n: string) => `{${n}}`);
}

function opId(ep: Endpoint): string {
  if (ep.operation) return `${ep.operation.type}${pascal(ep.operation.name)}`;
  const base = pascal(`${ep.method.toLowerCase()} ${ep.template.replace(/\{[^}]+\}/g, 'by id')}`);
  return base.charAt(0).toLowerCase() + base.slice(1);
}

export function toOpenApi(meta: NetSessionMeta, calls: NetCall[]): string {
  const eps = buildApiMap(calls, meta.pageUrl, true).filter((e) => e.method !== 'OPTIONS' && !e.types.includes('WebSocket'));
  const servers = new Set<string>();
  let pageOrigin = '';
  try {
    pageOrigin = new URL(meta.pageUrl).origin;
  } catch {
    // ''
  }
  const paths: Record<string, Record<string, unknown>> = {};
  const usedIds = new Set<string>();
  for (const ep of eps) {
    const origin = ep.origin || pageOrigin;
    servers.add(origin);
    // Paths are keyed per server; foreign origins get their host as a prefix tag.
    const path = openapiPath(ep);
    const item = (paths[ep.origin ? `${path}` : path] ??= {});
    const method = ep.method.toLowerCase();
    let id = opId(ep);
    let n = 2;
    while (usedIds.has(id)) id = `${opId(ep)}${n++}`;
    usedIds.add(id);
    const params: unknown[] = [
      ...ep.pathParams.map((p) => ({ name: p.name, in: 'path', required: true, schema: { type: 'string' }, example: p.examples[0] })),
      ...ep.query.map((q) => ({ name: q.name, in: 'query', required: q.seen === ep.seqs.length, schema: { type: 'string' }, example: q.examples[0] })),
    ];
    const responses: Record<string, unknown> = {};
    for (const code of Object.keys(ep.statuses)) {
      if (!/^\d{3}$/.test(code)) continue;
      responses[code] = {
        description: `Observed ${ep.statuses[code]} time(s)`,
        ...(Number(code) < 400 && ep.responseSchema ? { content: { 'application/json': { schema: toJsonSchema(ep.responseSchema) } } } : {}),
      };
    }
    if (Object.keys(responses).length === 0) responses['default'] = { description: 'No response observed' };
    const op: Record<string, unknown> = {
      operationId: id,
      summary: endpointLabel(ep),
      description: `Seen ${ep.seqs.length} time(s) in the recording (calls ${ep.seqs.slice(0, 10).map((s) => `#${s}`).join(', ')}${ep.seqs.length > 10 ? ', ...' : ''}).${ep.origin ? ` Server: ${ep.origin}.` : ''}`,
      parameters: params,
      responses,
    };
    if (ep.origin) op['servers'] = [{ url: ep.origin }];
    if (ep.requestSchema && !['get', 'head', 'delete'].includes(method)) {
      op['requestBody'] = { content: { [ep.operation ? 'application/json' : 'application/json']: { schema: toJsonSchema(ep.requestSchema) } } };
    }
    if (ep.auth.length > 0) op['x-peel-auth-headers'] = ep.auth;
    // GraphQL operations share one URL: suffix the path with a fragment so each is visible.
    if (ep.operation) {
      const gPath = `${path}#${ep.operation.type}-${ep.operation.name}`;
      (paths[gPath] ??= {})[method] = op;
    } else item[method] = op;
  }
  for (const [k, v] of Object.entries(paths)) if (Object.keys(v).length === 0) delete paths[k];
  const doc = {
    openapi: '3.1.0',
    info: {
      title: `${meta.title || meta.pageUrl} - observed API`,
      version: '0.0.0-observed',
      description:
        'Built by Peel It from real traffic. It lists only what was observed: endpoints, parameters and shapes that the recording never exercised are absent, and inferred types can be narrower than the real API.',
    },
    servers: [...servers].filter(Boolean).map((url) => ({ url })),
    paths,
  };
  return JSON.stringify(doc, null, 2);
}

// -- cURL / fetch -------------------------------------------------------------

const SKIP_HEADERS = /^(:|host$|content-length$|connection$|accept-encoding$|sec-ch-|sec-fetch-|user-agent$|referer$)/i;

function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function toCurl(c: NetCall): string {
  const parts = [`curl ${shq(c.url)}`];
  if (c.method !== 'GET') parts.push(`-X ${c.method}`);
  for (const [k, v] of c.requestHeaders) {
    if (SKIP_HEADERS.test(k)) continue;
    parts.push(`-H ${shq(`${k}: ${v.includes('<withheld') ? `$${k.toUpperCase().replace(/[^A-Z0-9]/g, '_')}` : v}`)}`);
  }
  if (c.requestBody !== null) parts.push(`--data-raw ${shq(c.requestBody)}`);
  return parts.join(' \\\n  ');
}

export function toFetch(c: NetCall): string {
  const headers: Record<string, string> = {};
  for (const [k, v] of c.requestHeaders) {
    if (SKIP_HEADERS.test(k) || /^cookie$/i.test(k)) continue;
    headers[k] = v.includes('<withheld') ? `<${k}>` : v;
  }
  const init: Record<string, unknown> = { method: c.method, headers };
  if (c.requestBody !== null) init['body'] = c.requestBody;
  if (c.requestHeaders.some(([k]) => /^cookie$/i.test(k))) init['credentials'] = 'include';
  return `await fetch(${JSON.stringify(c.url)}, ${JSON.stringify(init, null, 2)});`;
}

// -- Postman ------------------------------------------------------------------

export function toPostman(meta: NetSessionMeta, calls: NetCall[]): string {
  const eps = buildApiMap(calls, meta.pageUrl, true);
  const bySeq = new Map(calls.map((c) => [c.seq, c]));
  const vars = new Set<string>();
  const items = eps.map((ep) => {
    const c = bySeq.get(ep.exampleSeq ?? ep.seqs[0] ?? -1) ?? (bySeq.get(ep.seqs[0] ?? -1) as NetCall);
    const headers = c.requestHeaders
      .filter(([k]) => !SKIP_HEADERS.test(k))
      .map(([key, value]) => {
        if (value.includes('<withheld')) {
          const v = key.toLowerCase().replace(/[^a-z0-9]/g, '_');
          vars.add(v);
          return { key, value: `{{${v}}}` };
        }
        return { key, value };
      });
    return {
      name: endpointLabel(ep),
      request: {
        method: c.method,
        header: headers,
        url: c.url,
        ...(c.requestBody !== null ? { body: { mode: 'raw', raw: c.requestBody } } : {}),
      },
    };
  });
  return JSON.stringify(
    {
      info: {
        name: `${meta.title || meta.pageUrl} (Peel It)`,
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: items,
      variable: [...vars].map((key) => ({ key, value: '' })),
    },
    null,
    2,
  );
}

// -- TypeScript ---------------------------------------------------------------

/** The first meaningful label of a host: "api" for api.shop.com, "por63a50a6f" for a long app host. */
function hostTag(origin: string): string {
  try {
    const labels = new URL(origin).hostname.split('.');
    const first = labels[0] ?? '';
    const tail = first.split('-').filter(Boolean).pop() ?? first;
    return tail.length > 0 ? tail : 'host';
  } catch {
    return 'host';
  }
}

/**
 * v1.2: one type name per endpoint. The same path on two hosts (an app
 * shell and its micro-frontend both loading /appconfig.json) got the same
 * name and the file did not compile; the host now tells them apart.
 */
export function uniqueTypeName(base: string, origin: string, used: Set<string>): string {
  const key = (n: string): string => pascal(`${n} response`).toLowerCase();
  let name = base;
  if (used.has(key(name)) && origin !== '') name = `${base} ${hostTag(origin)}`;
  let n = 2;
  while (used.has(key(name))) name = `${base} ${n++}`;
  used.add(key(name));
  return name;
}

export function toTypes(meta: NetSessionMeta, calls: NetCall[]): string {
  const eps = buildApiMap(calls, meta.pageUrl, true);
  const out: string[] = [
    `// Types for the API observed on ${meta.pageUrl}`,
    '// Generated by Peel It from recorded responses. Optional fields (?) were missing in at least one response;',
    '// fields never observed are not here. Validate at runtime with the Zod schemas below before trusting them.',
    '',
  ];
  const zod: string[] = ["import { z } from 'zod';", ''];
  const used = new Set<string>();
  for (const ep of eps) {
    const name = uniqueTypeName(ep.operation ? `${ep.operation.name}` : `${ep.method.toLowerCase()} ${ep.template}`, ep.origin, used);
    if (ep.requestSchema && ep.method !== 'GET') {
      out.push(`// ${endpointLabel(ep)} - request`);
      out.push(toTypeScript(`${name} request`, ep.requestSchema));
      out.push('');
    }
    if (ep.responseSchema) {
      out.push(`// ${endpointLabel(ep)} - response (${ep.seqs.length} sample${ep.seqs.length === 1 ? '' : 's'})`);
      out.push(toTypeScript(`${name} response`, ep.responseSchema));
      out.push('');
      zod.push(`export const ${pascal(`${name} response`)}Schema = ${toZod(ep.responseSchema)};`, '');
    }
  }
  if (out.length === 4) out.push('// No JSON responses were recorded.');
  return `${out.join('\n')}\n// -- Zod -------------------------------------------------------------\n/*\n${zod.join('\n')}\n*/\n`;
}

// -- Playwright repro -----------------------------------------------------------

/** A waitForURL glob without the query (OAuth state, nonces and codes change every run). */
export function urlGlob(url: string): string {
  try {
    const u = new URL(url);
    return u.search !== '' || u.hash !== '' ? `${u.origin}${u.pathname}**` : `${u.origin}${u.pathname}`;
  } catch {
    return url;
  }
}

function selectorFor(i: NetInteraction): string | null {
  const t = i.target;
  if (!t) return null;
  return t.selector;
}

export function toPlaywright(meta: NetSessionMeta, interactions: NetInteraction[], marks: { t: number; note: string }[] = []): string {
  const lines: string[] = [
    "import { test, expect } from '@playwright/test';",
    '',
    `// Repro recorded by Peel It on ${meta.startedAt}`,
    `// Page: ${meta.pageUrl}`,
    '// Locators prefer test ids, ids, roles with names, labels and placeholders. Any page.locator(css) line',
    '// had nothing sturdier to hold on to: give that element a data-testid and it will be picked up next time.',
    '// Typed values are withheld unless recorded with "what I type" on: set PEEL_INPUT_n (and PEEL_SECRET) to replay them.',
    '',
    `test(${JSON.stringify(`repro: ${meta.title || meta.pageUrl}`.slice(0, 100))}, async ({ page }) => {`,
    `  const errors: string[] = [];`,
    `  page.on('pageerror', (e) => errors.push(e.message));`,
    `  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });`,
    `  await page.goto(${JSON.stringify(meta.pageUrl)});`,
  ];
  const events = [
    ...interactions.map((i) => ({ t: i.t, i })),
    ...marks.map((m) => ({ t: m.t, mark: m })),
  ].sort((a, b) => a.t - b.t);
  let lastUrl = meta.pageUrl;
  let typedN = 0;
  for (const e of events) {
    if ('mark' in e && e.mark) {
      lines.push(`  // BUG MARKED here${e.mark.note ? `: ${e.mark.note.replace(/\n/g, ' ')}` : ''}`);
      continue;
    }
    const i = (e as { i: NetInteraction }).i;
    const sel = selectorFor(i);
    if (i.kind === 'navigate') {
      if (i.pageUrl !== lastUrl) lines.push(`  await page.waitForURL(${JSON.stringify(urlGlob(i.pageUrl))});`);
      lastUrl = i.pageUrl;
      continue;
    }
    if (!sel) continue;
    const loc = i.target?.locator ?? `page.locator(${JSON.stringify(sel)})`;
    if (i.kind === 'click') lines.push(`  await ${loc}.click();`);
    else if (i.kind === 'input' || i.kind === 'change') {
      if (i.value === null) continue;
      if (i.value === '<withheld>') lines.push(`  await ${loc}.fill(process.env.PEEL_SECRET ?? ''); // value withheld at record time`);
      else if (/^<typed: \d+ chars>$/.test(i.value)) {
        const env = `PEEL_INPUT_${++typedN}`;
        lines.push(`  await ${loc}.fill(process.env.${env} ?? ''); // ${i.value.slice(1, -1)} withheld at record time`);
      }
      else if (i.value === 'checked' || i.value === 'unchecked') lines.push(`  await ${loc}.setChecked(${i.value === 'checked'});`);
      else if (i.target?.label.startsWith('select')) lines.push(`  await ${loc}.selectOption(${JSON.stringify(i.value)});`);
      else lines.push(`  await ${loc}.fill(${JSON.stringify(i.value)});`);
    } else if (i.kind === 'key' && i.key) lines.push(`  await ${loc}.press(${JSON.stringify(i.key)});`);
    // submit follows from the click / Enter that caused it
  }
  lines.push('  expect(errors, errors.join("\\n")).toEqual([]);', '});', '');
  // A field filled twice in a row with the same value is one step.
  return lines.filter((l, n) => !(n > 0 && l === lines[n - 1] && l.includes('.fill('))).join('\n');
}
