import { describe, expect, it } from 'vitest';
import { matchesRequest, matchesStatus, parseFilter } from '../src/netmode/filter';
import { maskHeaders } from '../src/netmode/headers';
import { bodyValues, linkCalls } from '../src/netmode/link';
import { renderNetworkMd, prettyBody } from '../src/netmode/render';
import type { NetCall, NetInteraction, NetSessionMeta, NetUiChange } from '../src/netmode/types';

function call(over: Partial<NetCall>): NetCall {
  return {
    sessionId: 's',
    requestId: 'r1',
    seq: 1,
    url: 'https://shop.test/api/search?q=shoes',
    method: 'GET',
    type: 'Fetch',
    startedAt: 10_000,
    endedAt: 10_200,
    status: 200,
    statusText: 'OK',
    protocol: 'h2',
    remoteAddress: '1.2.3.4:443',
    mimeType: 'application/json',
    requestHeaders: [['accept', 'application/json']],
    responseHeaders: [['content-type', 'application/json']],
    requestBody: null,
    responseBody: '{"items":[{"name":"Blue running shoes","price":12900}]}',
    responseBase64: false,
    responseNote: null,
    encodedBytes: 300,
    decodedBytes: 60,
    cache: null,
    timing: { requestTime: 1, dnsStart: 0, dnsEnd: 2, sendStart: 3, sendEnd: 4, receiveHeadersEnd: 150, contentDownload: 40 },
    durationMs: 200,
    initiator: { type: 'script', url: 'https://shop.test/app.js', line: 10, stack: ['search (https://shop.test/app.js:10:5)'] },
    redirects: [],
    failed: null,
    pageUrl: 'https://shop.test/',
    ...over,
  };
}

const click: NetInteraction = {
  sessionId: 's',
  t: 9_500,
  kind: 'click',
  target: { label: 'button#go "Search"', selector: 'button#go', role: null, text: 'Search', rect: { x: 0, y: 0, width: 10, height: 10 }, html: '<button id="go">Search</button>' },
  value: null,
  key: null,
  pageUrl: 'https://shop.test/',
};

const change: NetUiChange = {
  sessionId: 's',
  t: 10_400,
  label: 'ul.results',
  selector: 'main > ul.results',
  text: 'Blue running shoes $129.00',
  html: '<ul class="results"><li>Blue running shoes</li></ul>',
  pageUrl: 'https://shop.test/',
};

describe('network filter', () => {
  it('records everything when empty', () => {
    const f = parseFilter('');
    expect(f.summary).toContain('every request');
    expect(matchesRequest(f, 'all', { url: 'https://x.test/a.png', method: 'GET', type: 'Image' })).toBe(true);
  });
  it('matches words, excludes, regex, method and type', () => {
    const f = parseFilter('api graphql -analytics /\\/v\\d+\\// method:POST');
    expect(matchesRequest(f, 'all', { url: 'https://x.test/api/items', method: 'POST', type: 'Fetch' })).toBe(true);
    expect(matchesRequest(f, 'all', { url: 'https://x.test/api/items', method: 'GET', type: 'Fetch' })).toBe(false);
    expect(matchesRequest(f, 'all', { url: 'https://x.test/analytics/api', method: 'POST', type: 'Fetch' })).toBe(false);
    expect(matchesRequest(f, 'all', { url: 'https://x.test/v2/orders', method: 'POST', type: 'XHR' })).toBe(true);
    expect(matchesRequest(parseFilter('type:xhr'), 'all', { url: 'https://x', method: 'GET', type: 'Fetch' })).toBe(false);
  });
  it('API scope drops static files', () => {
    const f = parseFilter('');
    expect(matchesRequest(f, 'api', { url: 'https://x.test/app.js', method: 'GET', type: 'Script' })).toBe(false);
    expect(matchesRequest(f, 'api', { url: 'https://x.test/q', method: 'GET', type: 'XHR' })).toBe(true);
  });
  it('status filters apply on response', () => {
    const f = parseFilter('status:4xx');
    expect(matchesStatus(f, 404)).toBe(true);
    expect(matchesStatus(f, 200)).toBe(false);
    expect(matchesStatus(parseFilter(''), 500)).toBe(true);
  });
});

describe('header masking', () => {
  it('keeps cookie names and auth schemes, withholds values', () => {
    const masked = maskHeaders(
      [
        ['Cookie', 'sid=abc; theme=dark'],
        ['Authorization', 'Bearer eyJhbGciOi.secret'],
        ['Accept', 'text/html'],
      ],
      false,
    );
    expect(masked[0]?.[1]).toMatch(/^sid=<withheld #[0-9a-f]{6}>; theme=<withheld #[0-9a-f]{6}>$/);
    expect(masked[0]?.[1]).not.toContain('abc');
    expect(masked[1]?.[1]).toMatch(/^Bearer <withheld: \d+ chars #[0-9a-f]{6}>$/);
    // the same secret gets the same fingerprint in another header
    const again = maskHeaders([['Authorization', 'Bearer eyJhbGciOi.secret']], false);
    expect(again[0]?.[1]).toBe(masked[1]?.[1]);
    expect(masked[2]?.[1]).toBe('text/html');
    expect(maskHeaders([['Cookie', 'a=b']], true)[0]?.[1]).toBe('a=b');
  });
});

describe('linking calls to the UI', () => {
  it('extracts distinctive values from JSON', () => {
    const values = bodyValues('{"a":"Blue running shoes","b":12900,"c":true,"d":"ok"}', 'application/json');
    expect(values).toContain('Blue running shoes');
    expect(values).toContain('12900');
    expect(values).not.toContain('true');
  });
  it('ties a call to the click before it and the region that shows its data', () => {
    const [link] = linkCalls([call({})], [click], [change]);
    expect(link?.trigger).toBe(0);
    expect(link?.rendered[0]?.ui).toBe(0);
    expect(link?.rendered[0]?.matched).toContain('Blue running shoes');
  });
  it('a call long after the click is background', () => {
    const [link] = linkCalls([call({ startedAt: 20_000, endedAt: 20_100 })], [click], []);
    expect(link?.trigger).toBeNull();
    expect(link?.triggerReason).toContain('script');
  });
});

describe('Network MD', () => {
  const meta: NetSessionMeta = {
    kind: 'net',
    id: 's',
    tabId: 1,
    status: 'done',
    startedAt: new Date(9_000).toISOString(),
    endedAt: new Date(12_000).toISOString(),
    pageUrl: 'https://shop.test/',
    title: 'Shop',
    options: { filter: 'api', scope: 'all', reload: false, includeSecrets: false },
    counts: { calls: 1, ignored: 4, bytes: 300, interactions: 1, uiChanges: 1 },
    recent: [],
    mdFileName: null,
    mdBytes: null,
    error: null,
  };
  it('writes every section, the full body and the links', () => {
    const big = JSON.stringify({ rows: Array.from({ length: 3000 }, (_, i) => ({ i, name: `row ${i}` })) });
    const md = renderNetworkMd({
      meta,
      calls: [call({}), call({ seq: 2, requestId: 'r2', url: 'https://shop.test/api/big', responseBody: big })],
      interactions: [click],
      ui: [change],
    });
    expect(md).toContain('## 0. Session');
    expect(md).toContain('## 1. Timeline');
    expect(md).toContain('## 2. Call index');
    expect(md).toContain('## 3. Calls in full');
    expect(md).toContain('## 4. UI changes');
    expect(md).toContain('Clicked button#go "Search"');
    expect(md).toContain('"Blue running shoes"');
    expect(md).toContain('"name": "row 2999"'); // nothing truncated
    expect(md).toContain('| q | shoes |');
    expect(md).toContain('Waiting for server (TTFB)');
  });
  it('fences bodies that contain backticks safely', () => {
    const md = renderNetworkMd({ meta, calls: [call({ responseBody: 'a ``` b', mimeType: 'text/plain' })], interactions: [], ui: [] });
    expect(md).toContain('````\na ``` b\n````');
  });
  it('pretty-prints JSON and keeps other text verbatim', () => {
    expect(prettyBody('{"a":1}', null).text).toBe('{\n  "a": 1\n}');
    expect(prettyBody('<b>x</b>', 'text/html').lang).toBe('html');
  });
});

describe('navigation attribution', () => {
  it('does not blame a click for an address-bar navigation 1.3 s later', () => {
    const nav = call({ type: 'Document', url: 'https://shop.test/?page=2', startedAt: 9_500 + 1300, endedAt: 9_500 + 1400 });
    const [link] = linkCalls([nav], [click], [change]);
    expect(link?.trigger).toBeNull();
    expect(link?.rendered).toEqual([]);
  });
  it('credits a link click for the navigation it starts', () => {
    const linkClick = { ...click, target: { ...click.target!, label: 'a.next "Next"' } };
    const nav = call({ type: 'Document', startedAt: 9_700, endedAt: 9_800 });
    expect(linkCalls([nav], [linkClick], [])[0]?.trigger).toBe(0);
  });
});
