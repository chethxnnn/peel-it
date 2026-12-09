import { describe, expect, it } from 'vitest';
import { buildApiMap, templatePath } from '../src/analysis/api-map';
import { findCauses, missingProperty, fieldErrors } from '../src/analysis/causes';
import { toCurl, toHar, toOpenApi, toPlaywright, toTypes } from '../src/analysis/exports';
import { authFlows, dataDeps } from '../src/analysis/flow';
import { decodeGraphql } from '../src/analysis/graphql';
import { inferFromBodies, toTypeScript, toZod } from '../src/analysis/schema';
import { buildStory, tidySteps } from '../src/analysis/story';
import { maskHeaders } from '../src/netmode/headers';
import { linkCalls } from '../src/netmode/link';
import { renderDebugMd } from '../src/netmode/render-debug';
import { renderNetworkMd } from '../src/netmode/render';
import { rawEntries } from '../src/netmode/raw';
import type { NetCall, NetConsole, NetInteraction, NetSessionMeta } from '../src/netmode/types';
import { crc32, zip } from '../src/shared/zip';

function call(over: Partial<NetCall>): NetCall {
  return {
    sessionId: 's', requestId: 'r', seq: 1, url: 'https://shop.test/api/items/123', method: 'GET', type: 'Fetch',
    startedAt: 10_000, endedAt: 10_100, status: 200, statusText: 'OK', protocol: 'h2', remoteAddress: null,
    mimeType: 'application/json', requestHeaders: [], responseHeaders: [], requestBody: null,
    responseBody: '{"id":123,"name":"Shoe"}', responseBase64: false, responseNote: null, encodedBytes: 100,
    decodedBytes: 30, cache: null, timing: null, durationMs: 100,
    initiator: { type: 'script', url: 'https://shop.test/app.js', line: 1, stack: [], asyncChain: [] },
    redirects: [], failed: null, pageUrl: 'https://shop.test/', ...over,
  };
}

function act(over: Partial<NetInteraction>): NetInteraction {
  return {
    sessionId: 's', t: 9_990, kind: 'click',
    target: { label: 'button#go "Search"', selector: 'button#go', role: null, text: 'Search', rect: { x: 0, y: 0, width: 1, height: 1 }, html: '' },
    value: null, key: null, pageUrl: 'https://shop.test/', ...over,
  };
}

function con(over: Partial<NetConsole>): NetConsole {
  return { sessionId: 's', t: 10_150, kind: 'exception', level: 'error', text: "TypeError: Cannot read properties of undefined (reading 'items')", url: 'https://shop.test/app.js', line: 42, column: 7, stack: ['useCart (https://shop.test/app.js:42:7)'], source: 'exception', ignored: false, pageUrl: 'https://shop.test/', ...over };
}

const meta: NetSessionMeta = {
  kind: 'net', id: 's', tabId: 1, status: 'done', startedAt: new Date(9_000).toISOString(), endedAt: new Date(20_000).toISOString(),
  pageUrl: 'https://shop.test/', title: 'Shop', options: { filter: '', scope: 'all', reload: false, includeSecrets: false, mode: 'debug' },
  counts: { calls: 0, ignored: 0, bytes: 0, interactions: 0, uiChanges: 0 }, recent: [], mdFileName: null, mdBytes: null, error: null, marks: [],
};

describe('api map', () => {
  it('templates ids, uuids and hashes', () => {
    expect(templatePath('/api/users/123/orders/9f1c2b7e-1a2b-4c3d-8e9f-0123456789ab').template).toBe('/api/users/{id}/orders/{uuid}');
    expect(templatePath('/static/a1b2c3d4e5f60718293a.js').template).toBe('/static/a1b2c3d4e5f60718293a.js');
    expect(templatePath('/v2/search').template).toBe('/v2/search');
  });
  it('groups calls into endpoints with merged schemas', () => {
    const eps = buildApiMap(
      [
        call({ seq: 1, url: 'https://shop.test/api/items/1?lang=en', responseBody: '{"id":1,"name":"A","tags":["x"]}' }),
        call({ seq: 2, url: 'https://shop.test/api/items/2?lang=fr', responseBody: '{"id":2,"name":"B"}' }),
        call({ seq: 3, url: 'https://cdn.test/img.png', type: 'Image', mimeType: 'image/png', responseBody: null }),
      ],
      'https://shop.test/',
    );
    expect(eps).toHaveLength(1);
    const ep = eps[0]!;
    expect(ep.template).toBe('/api/items/{id}');
    expect(ep.seqs).toEqual([1, 2]);
    expect(ep.query[0]?.examples).toEqual(['en', 'fr']);
    expect(ep.responseSchema?.required).toEqual(['id', 'name']);
    expect(Object.keys(ep.responseSchema?.properties ?? {})).toContain('tags');
  });
  it('splits GraphQL operations', () => {
    const q = (name: string) => call({ method: 'POST', url: 'https://shop.test/graphql', requestBody: JSON.stringify({ query: `query ${name} { x }`, variables: { a: 1 } }) });
    const eps = buildApiMap([q('GetCart'), q('GetUser'), q('GetCart')], 'https://shop.test/');
    expect(eps.map((e) => e.operation?.name)).toEqual(['GetCart', 'GetUser']);
    expect(decodeGraphql(call({ url: 'https://x.test/graphql?operationName=Feed&extensions=%7B%22persistedQuery%22%3A%7B%22sha256Hash%22%3A%22abc%22%7D%7D' }))?.hash).toBe('abc');
  });
});

describe('schema', () => {
  it('prints TypeScript and Zod with optional fields', () => {
    const s = inferFromBodies(['{"items":[{"id":1,"title":"a"}],"next":null}', '{"items":[{"id":2}],"next":"c2"}'])!;
    const ts = toTypeScript('cart response', s);
    expect(ts).toContain('export interface CartResponse');
    expect(ts).toContain('items: CartResponseItem[]');
    expect(ts).toContain('title?: string;');
    expect(ts).toContain('next: null | string;');
    expect(toZod(s)).toContain('z.string().nullable()');
  });
});

describe('flow', () => {
  it('follows a token from a login response to later Authorization headers by fingerprint', () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.payload.signature';
    const login = call({ seq: 1, method: 'POST', url: 'https://shop.test/api/login', responseBody: JSON.stringify({ accessToken: token }) });
    const later = call({ seq: 2, requestHeaders: maskHeaders([['Authorization', `Bearer ${token}`]], false) });
    const flows = authFlows([login, later]);
    expect(flows[0]?.carrier).toBe('Authorization (Bearer)');
    expect(flows[0]?.source).toEqual({ seq: 1, where: 'response body accessToken' });
    expect(JSON.stringify(flows)).not.toContain(token);
  });
  it('finds ids sent back in later URLs', () => {
    const deps = dataDeps([
      call({ seq: 1, url: 'https://shop.test/api/cart', responseBody: '{"cartId":"crt_88812"}' }),
      call({ seq: 2, url: 'https://shop.test/api/cart/crt_88812/items' }),
    ]);
    expect(deps[0]).toMatchObject({ from: 1, to: 2, field: 'cartId', where: 'URL' });
  });
});

describe('causality', () => {
  it('marks a synchronous call right after a click as measured', () => {
    const l = linkCalls([call({ startedAt: 10_000 })], [act({ t: 9_950 })], []);
    expect(l[0]?.confidence).toBe('measured');
  });
  it('labels an awaited call as inferred', () => {
    const l = linkCalls([call({ startedAt: 10_000, initiator: { type: 'script', url: null, line: null, stack: [], asyncChain: ['await'] } })], [act({ t: 9_700 })], []);
    expect(l[0]?.confidence).toBe('inferred');
  });
  it('never blames a click for setInterval polling', () => {
    const l = linkCalls([call({ startedAt: 10_000, initiator: { type: 'script', url: null, line: null, stack: [], asyncChain: ['setInterval'] } })], [act({ t: 9_990 })], []);
    expect(l[0]?.trigger).toBeNull();
    expect(l[0]?.triggerReason).toMatch(/polling/);
  });
});

describe('story', () => {
  it('merges a click and its submit into one step', () => {
    const steps = tidySteps([act({ t: 1000 }), act({ t: 1010, kind: 'submit', target: { label: 'form#sf', selector: 'form#sf', role: null, text: '', rect: { x: 0, y: 0, width: 1, height: 1 }, html: '' } })]);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.action).toContain('Clicked the "Search" button');
  });
  it('tells what happened in plain words', () => {
    const calls = [call({ startedAt: 10_000 })];
    const { lines } = buildStory(calls, [act({ t: 9_990 })], [], [con({ t: 10_200 })]);
    expect(lines[0]?.text).toMatch(/Clicked the "Search" button\. The site called #1 GET \/api\/items\/123 \(200\)\. Then an error appeared/);
  });
});

describe('causes', () => {
  it('reads property names out of TypeErrors', () => {
    expect(missingProperty("Cannot read properties of undefined (reading 'items')")).toBe('items');
    expect(missingProperty("undefined is not an object (evaluating 'cart.items')")).toBe('items');
  });
  it('ranks a 500 and ties a TypeError to the response that lacks the field', () => {
    const c500 = call({ seq: 4, method: 'POST', url: 'https://shop.test/api/cart', status: 500, responseBody: '{"error":"db timeout"}', endedAt: 10_100 });
    const causes = findCauses([c500], [con({ t: 10_140 })]);
    expect(causes[0]?.rule).toBe('chain');
    expect(causes[0]?.evidence.join(' ')).toContain('db timeout');
    expect(causes[0]?.calls).toEqual([4]);
    // the 500 is the chain's first link, not a separate finding
    expect(causes.filter((c) => c.rule === 'server-error')).toHaveLength(0);
  });
  it('ties a TypeError to the failed call, not a ping that finished later', () => {
    const c500 = call({ seq: 4, method: 'POST', url: 'https://shop.test/api/cart', status: 500, responseBody: '{"error":"db timeout"}', endedAt: 10_100 });
    const ping = call({ seq: 5, url: 'https://shop.test/api/ping', status: 200, responseBody: '{"ok":true}', startedAt: 10_050, endedAt: 10_130 });
    const causes = findCauses([c500, ping], [con({ t: 10_140 })]);
    expect(causes[0]?.rule).toBe('chain');
    expect(causes[0]?.calls).toEqual([4]);
    expect(causes.some((c) => c.calls.includes(5))).toBe(false);
  });
  it('prefers the call that shares a stack frame with the error', () => {
    const a = call({ seq: 1, url: 'https://shop.test/api/a', status: 200, responseBody: '{"x":1}', endedAt: 10_120, initiator: { type: 'script', url: null, line: null, stack: ['loadCart (https://shop.test/app.js:10:3)'] } });
    const b = call({ seq: 2, url: 'https://shop.test/api/b', status: 200, responseBody: '{"y":1}', endedAt: 10_130, initiator: { type: 'script', url: null, line: null, stack: ['poll (https://shop.test/poll.js:1:1)'] } });
    const causes = findCauses([a, b], [con({ t: 10_140, stack: ['renderCart (https://shop.test/app.js:40:9)', 'loadCart (https://shop.test/app.js:12:5)'] })]);
    const shape = causes.find((c) => c.rule === 'shape-mismatch');
    expect(shape?.calls).toEqual([1]);
    expect(shape?.evidence.join(' ')).toContain('loadCart');
  });
  it('flags CORS, auth expiry and loops', () => {
    const calls = [
      call({ seq: 1, status: 200 }),
      call({ seq: 2, status: 401, responseBody: '{"message":"jwt expired"}' }),
      call({ seq: 3, failed: 'net::ERR_FAILED (CORS: MissingAllowOriginHeader)', status: null, url: 'https://api.other.test/x' }),
      ...Array.from({ length: 10 }, (_, i) => call({ seq: 10 + i, url: 'https://shop.test/api/poll', startedAt: 11_000 + i * 100 })),
    ];
    const rules = findCauses(calls, []).map((c) => c.rule);
    expect(rules).toContain('auth');
    expect(rules).toContain('cors-block');
    expect(rules).toContain('request-loop');
  });
  it('extracts field errors', () => {
    expect(fieldErrors('{"errors":[{"field":"email","message":"is invalid"}]}')).toEqual(['email: is invalid']);
  });
});

describe('exports', () => {
  const calls = [
    call({ seq: 1, method: 'POST', url: 'https://shop.test/api/cart', requestBody: '{"sku":"A1"}', requestHeaders: maskHeaders([['Authorization', 'Bearer secret-token-value'], ['content-type', 'application/json']], false) }),
  ];
  it('writes valid HAR and OpenAPI', () => {
    const har = JSON.parse(toHar(meta, calls));
    expect(har.log.version).toBe('1.2');
    expect(har.log.entries[0].request.postData.text).toBe('{"sku":"A1"}');
    const oa = JSON.parse(toOpenApi(meta, calls));
    expect(oa.openapi).toBe('3.1.0');
    expect(oa.paths['/api/cart'].post.requestBody).toBeTruthy();
  });
  it('never leaks masked secrets into cURL', () => {
    const curl = toCurl(calls[0]!);
    expect(curl).not.toContain('secret-token-value');
    expect(curl).toContain('$AUTHORIZATION');
  });
  it('writes types and a Playwright repro', () => {
    expect(toTypes(meta, calls)).toContain('export interface');
    const spec = toPlaywright(meta, [act({}), act({ kind: 'input', value: 'blue', target: { label: 'input#q', selector: 'input#q', role: null, text: '', rect: { x: 0, y: 0, width: 1, height: 1 }, html: '' } })], [{ t: 99_999, note: 'cart empty' }]);
    expect(spec).toContain("page.locator(\"button#go\").click()");
    expect(spec).toContain('.fill("blue")');
    expect(spec).toContain('BUG MARKED here: cart empty');
  });
});

describe('reports', () => {
  const calls = [call({ seq: 1, status: 500, responseBody: '{"message":"boom"}' })];
  const bundle = { meta, calls, interactions: [act({})], ui: [], console: [con({})], shots: [] };
  it('bug report leads with a verdict and steps', () => {
    const md = renderDebugMd(bundle);
    expect(md).toMatch(/^# BUG REPORT/);
    expect(md).toContain('## 1. Verdict');
    expect(md).toContain('## 2. Steps to reproduce');
    expect(md).toContain('## 4. Likely causes, ranked');
    expect(md).toContain('boom');
  });
  it('network short file has the new sections', () => {
    const md = renderNetworkMd(bundle, { length: 'short' });
    for (const h of ['## A. What happened', '## B. API map', '## C. Auth and data flow', '## D. Console', '## 0. Session', '## 3. Calls in full (one example per endpoint)'])
      expect(md).toContain(h);
  });
  it('raw export lists every format', () => {
    const names = rawEntries(bundle).map((e) => e.name);
    expect(names).toEqual(expect.arrayContaining(['network.md', 'bug-report.md', 'session.har', 'openapi.json', 'api-types.ts', 'postman.json', 'repro.spec.ts', 'session.json']));
  });
});

describe('zip', () => {
  it('computes the standard CRC32 and a well-formed archive', () => {
    expect(crc32(new TextEncoder().encode('123456789')).toString(16)).toBe('cbf43926');
    const z = zip([{ name: 'a.txt', data: 'hi' }]);
    const v = new DataView(z.buffer);
    expect(v.getUint32(0, true)).toBe(0x04034b50);
    expect(v.getUint32(z.length - 22, true)).toBe(0x06054b50);
  });
});

import { schemaChanges, diffSessions, renderDiffMd } from '../src/analysis/diff';
import { detectConcepts, toLesson, lessonFileName } from '../src/generate/lesson';
import { demote, sourcesFor, renderMasterMd, renderShortReport } from '../src/analysis/master';
import { installPlan, mergeBlock, guideBlock } from '../src/shared/agents';

describe('v1.0 extras', () => {
  it('diffs response shapes', () => {
    const a = { type: 'object' as const, properties: { id: { type: 'integer' as const }, name: { type: 'string' as const } } };
    const b = { type: 'object' as const, properties: { id: { type: 'string' as const }, email: { type: 'string' as const } } };
    const ch = schemaChanges(a, b);
    expect(ch).toContainEqual({ path: 'id', change: 'type', from: 'integer', to: 'string' });
    expect(ch).toContainEqual({ path: 'email', change: 'added', to: 'string' });
    expect(ch).toContainEqual({ path: 'name', change: 'removed', from: 'string' });
  });
  it('detects concepts for Learn mode', () => {
    const md = 'display: grid; transition: opacity 200ms; aria-label="x" GET /api/items';
    const ids = detectConcepts(md).map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['grid', 'motion', 'a11y', 'fetch']));
    expect(toLesson('# Magic\n\nbody')).toContain('## Concepts in this component');
    expect(lessonFileName('peel-github-card.md')).toBe('peel-lesson-github-card.md');
  });
  it('demotes headings outside code fences', () => {
    expect(demote('# A\n```\n# not\n```\n## B', 2)).toBe('### A\n```\n# not\n```\n#### B');
  });
  it('merges the agent guide block idempotently', () => {
    const once = mergeBlock('# My project\n', guideBlock());
    const twice = mergeBlock(once, guideBlock());
    expect(twice).toBe(once);
    expect(installPlan('claude').map((f) => f.path)).toContain('.claude/skills/peel-it/SKILL.md');
    expect(installPlan('cursor', [{ name: 'DESIGN.md', text: 'x' }]).map((f) => f.path)).toContain('DESIGN.md');
  });
});

describe('session diff and master file', () => {
  it('compares two recordings across origins', () => {
    const a = { meta, calls: [call({ seq: 1, url: 'https://staging.shop.test/api/items/1', responseBody: '{"id":1,"name":"A"}' })] };
    const b = { meta, calls: [call({ seq: 1, url: 'https://shop.test/api/items/1', status: 500, responseBody: '{"id":"1"}' }), call({ seq: 2, url: 'https://shop.test/api/cart' })] };
    const d = diffSessions(a, b);
    expect(d.changed.length).toBe(1);
    expect(d.changed[0]?.statusTo).toBe('500');
    expect(d.added.some((x) => x.includes('/api/cart'))).toBe(true);
    expect(renderDiffMd(meta, meta, d)).toContain('## Changed');
  });
  it('links a peel to the calls that fed it', () => {
    const peel = { jobId: 'j', title: 'Product card', at: 0, markdown: '# Magic MD\n\nbody', digest: 'div.card "Running Shoe Pro" span "$129"' };
    const src = sourcesFor(peel, [call({ responseBody: '{"title":"Running Shoe Pro","price":12900}' }), call({ seq: 2, responseBody: '{"x":"Unrelated thing"}' })]);
    expect(src.length).toBe(1);
    expect(src[0]?.matched).toContain('Running Shoe Pro');
    const md = renderMasterMd({ meta, calls: [call({ responseBody: '{"title":"Running Shoe Pro"}' })], interactions: [], ui: [] }, [peel]);
    expect(md).toContain('## Part 3: Where each component gets its data');
    expect(md).toContain('#### Component: Product card'.replace('####', '###'));
  });
  it('writes a short report that leads with the bug when something failed', () => {
    const bad = { ...meta, counts: { ...meta.counts, errors: 1, failed: 1 } };
    const big = 'x'.repeat(40_000);
    const b = { meta: bad, calls: [call({ seq: 1, status: 500, responseBody: `{"message":"boom","pad":"${big}"}` })], interactions: [act({})], ui: [], console: [con({})], shots: [] };
    const short = renderShortReport(b, []);
    expect(short).toContain('the bug comes first');
    expect(short).toContain('## 1. Verdict');
    expect(short).toContain('## 4. Likely causes');
    expect(short).not.toContain('## 6. Failed calls in full');
    expect(short.length).toBeLessThan(6000);
    const ok = renderShortReport({ meta: { ...meta, counts: { ...meta.counts, errors: 0, failed: 0 } }, calls: [call({})], interactions: [], ui: [] }, []);
    expect(ok).toContain('leads with the API map');
    expect(ok).toContain('## B. API map');
  });
});
