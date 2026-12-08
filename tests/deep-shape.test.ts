import { describe, expect, it } from 'vitest';
import {
  componentTokens,
  shapeBody,
  shapeDeepRecords,
  shapeStack,
  shapeUrl,
} from '../src/deep/shape';

describe('shapeUrl', () => {
  it('strips the query string and keeps origin + path', () => {
    expect(shapeUrl('https://api.example.com/v1/find?q=secret&p=2')).toBe(
      'https://api.example.com/v1/find',
    );
  });
  it('scrubs token-like path segments', () => {
    const shaped = shapeUrl('https://fls-eu.amazon.com/1/batch/1/OP/C40QS6ZKX5K9M8M2WX1N$x');
    expect(shaped).not.toContain('C40QS6ZKX5K9M8M2WX1N');
  });
});

describe('shapeBody', () => {
  it('redacts secrets and truncates', () => {
    const body = shapeBody('{"api_key": "supersecretvalue", "pad": "' + 'x'.repeat(3000) + '"}');
    expect(body).not.toContain('supersecretvalue');
    expect(body!.length).toBeLessThanOrEqual(1504);
  });
  it('returns null for empty bodies', () => {
    expect(shapeBody('')).toBeNull();
    expect(shapeBody(null)).toBeNull();
  });
});

describe('shapeStack', () => {
  it('keeps top frames and drops the Error header', () => {
    const stack = [
      'Error',
      '    at Object.fetch (https://www.amazon.in/assets/nav.js:1:100)',
      '    at HTMLInputElement.oninput (https://www.amazon.in/assets/nav.js:2:50)',
      '    at https://www.amazon.in/assets/other.js:3:1',
      '    at fourth (https://www.amazon.in/assets/other.js:4:1)',
    ].join('\n');
    const shaped = shapeStack(stack);
    expect(shaped).toContain('nav.js:1:100');
    expect(shaped).not.toContain('fourth');
  });
});

describe('componentTokens', () => {
  it('keeps distinctive tokens and drops short words', () => {
    const tokens = componentTokens({
      rootId: 'glow-ingress-block',
      rootClasses: ['nav-searchbar'],
      childIds: ['twotabsearchtextbox'],
      note: 'how is the location fetched',
    });
    expect(tokens).toContain('glow-ingress-block');
    expect(tokens).toContain('twotabsearchtextbox');
    expect(tokens).toContain('location');
    expect(tokens).not.toContain('how');
    expect(tokens).not.toContain('the');
  });
});

describe('shapeDeepRecords', () => {
  const tokens = ['glow-ingress-block', 'location'];

  it('shapes a fetch record, marks relevance, and consumes its baseline twin', () => {
    const shaped = shapeDeepRecords({
      raw: [
        { kind: 'recorder-installed', atMs: 5 },
        {
          kind: 'fetch',
          atMs: 120,
          method: 'GET',
          url: 'https://www.amazon.in/location/data?x=1',
          status: 200,
          durationMs: 42,
          requestBody: null,
          responseBody: '{"city":"Bengaluru"}',
          stack: 'Error\n    at a (https://www.amazon.in/a.js:1:1)',
        },
      ],
      baseline: [
        { method: 'GET', url: 'https://www.amazon.in/location/data', status: 200 },
        { method: 'GET', url: 'https://images.amazon.com/pixel.png', status: 200 },
      ],
      tokens,
      capped: false,
    });
    expect(shaped.recorderInstalledAtMs).toBe(5);
    expect(shaped.totals.allCalls).toBe(2); // fetch + leftover baseline row
    const fetchCall = shaped.calls.find((c) => c.channel === 'fetch');
    expect(fetchCall?.relevant).toBe(true);
    expect(fetchCall?.responseBody).toContain('Bengaluru');
    const baselineRow = shaped.calls.find((c) => c.channel === 'webrequest');
    expect(baselineRow?.url).toContain('pixel.png');
    expect(baselineRow?.relevant).toBe(false);
  });

  it('turns geolocation records into events and never carries coordinates', () => {
    const shaped = shapeDeepRecords({
      raw: [
        { kind: 'geolocation', atMs: 10, method: 'getCurrentPosition' },
        { kind: 'geolocation-result', atMs: 30, method: 'getCurrentPosition', outcome: 'success' },
      ],
      baseline: [],
      tokens,
      capped: false,
    });
    expect(shaped.events.filter((e) => e.kind === 'geolocation')).toHaveLength(2);
    expect(JSON.stringify(shaped.events)).not.toMatch(/12\.9|77\.5/);
  });

  it('keeps websocket opens and messages as events', () => {
    const shaped = shapeDeepRecords({
      raw: [
        { kind: 'websocket-open', atMs: 1, url: 'wss://example.com/socket' },
        { kind: 'websocket-message', atMs: 2, url: 'wss://example.com/socket', direction: 'received', data: 'hello' },
      ],
      baseline: [],
      tokens,
      capped: false,
    });
    expect(shaped.events.map((e) => e.kind)).toEqual(['websocket-open', 'websocket-message']);
  });
});

describe('shapeDeepRecords v0.5.3', () => {
  it('shapes beacon records as calls with bodies', () => {
    const shaped = shapeDeepRecords({
      raw: [
        {
          kind: 'beacon',
          atMs: 700,
          method: 'POST',
          url: 'https://unagi.amazon.in/1/events/metrics?x=1',
          status: null,
          requestBody: 'event=pageview',
          responseBody: null,
          stack: '',
        },
      ],
      baseline: [],
      tokens: [],
      capped: false,
    });
    expect(shaped.calls).toHaveLength(1);
    expect(shaped.calls[0]?.channel).toBe('beacon');
    expect(shaped.calls[0]?.requestBody).toBe('event=pageview');
  });

  it('carries baseline timestamps instead of zeroing them', () => {
    const shaped = shapeDeepRecords({
      raw: [],
      baseline: [{ method: 'GET', url: 'https://www.amazon.in/s', status: 200, atMs: 1234 }],
      tokens: [],
      capped: false,
    });
    expect(shaped.calls[0]?.atMs).toBe(1234);
  });

  it('marks an address-suggestion call relevant via an endpoint token', () => {
    const shaped = shapeDeepRecords({
      raw: [
        {
          kind: 'fetch',
          atMs: 50,
          method: 'GET',
          url: 'https://addresssuggest-eu.amazon.com/v1/lookup/places?q=560',
          status: 200,
          durationMs: 90,
          requestBody: null,
          responseBody: '{"places":[]}',
          stack: '',
        },
      ],
      baseline: [],
      tokens: ['glow-ingress-block', 'addresssuggest'],
      capped: false,
    });
    expect(shaped.calls[0]?.relevant).toBe(true);
  });
});

describe('shapeDeepRecords v0.5.4 relevance precision', () => {
  const adsCall = {
    kind: 'fetch' as const,
    atMs: 100,
    method: 'HEAD',
    url: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',
    status: 0,
    durationMs: 700,
    requestBody: null,
    responseBody: null,
    stack: 'at y (chrome-extension://abc123/assets/recorder-main.ts-x.js:1:419)\nat fetchWrapper (https://m.media-amazon.com/images/I/pack.js:1:50)',
  };

  it('does NOT mark ads/telemetry calls relevant via bundle-origin substrings', () => {
    const shaped = shapeDeepRecords({
      raw: [adsCall],
      baseline: [],
      tokens: ['glow-ingress-block'],
      relevantHosts: ['addresssuggest-eu.amazon.com'],
      capped: false,
    });
    expect(shaped.calls[0]?.relevant).toBe(false);
    expect(shaped.calls.filter((c) => c.relevant)).toHaveLength(0);
  });

  it('marks a call relevant on exact hostname match with a trusted host', () => {
    const shaped = shapeDeepRecords({
      raw: [
        {
          kind: 'fetch',
          atMs: 50,
          method: 'GET',
          url: 'https://addresssuggest-eu.amazon.com/v1/lookup/places?q=5600',
          status: 200,
          durationMs: 90,
          requestBody: null,
          responseBody: '{"places":[]}',
          stack: '',
        },
      ],
      baseline: [],
      tokens: ['glow-ingress-block'],
      relevantHosts: ['addresssuggest-eu.amazon.com'],
      capped: false,
    });
    expect(shaped.calls[0]?.relevant).toBe(true);
  });

  it('strips the recorder own frames from stackTop', () => {
    const shaped = shapeDeepRecords({
      raw: [adsCall],
      baseline: [],
      tokens: [],
      capped: false,
    });
    expect(shaped.calls[0]?.stackTop).not.toContain('chrome-extension://');
    expect(shaped.calls[0]?.stackTop).toContain('fetchWrapper');
  });
});

describe('interaction-timed relevance (v0.7.0)', () => {
  it('marks calls that start right after a component interaction', async () => {
    const { shapeDeepRecords } = await import('../src/deep/shape');
    const shaped = shapeDeepRecords({
      raw: [
        { kind: 'fetch', atMs: 5000, method: 'GET', url: 'http://localhost/api/suggest?q=h' },
        { kind: 'fetch', atMs: 20000, method: 'GET', url: 'http://localhost/telemetry' },
      ],
      baseline: [],
      tokens: [],
      relevantHosts: [],
      interactionTimesMs: [4900],
      capped: false,
    });
    expect(shaped.calls.map((c) => c.relevant)).toEqual([true, false]);
  });
});

describe('relative fetch URLs (v0.7.0)', () => {
  it('resolve against the page and corroborate with the baseline instead of duplicating', async () => {
    const { shapeDeepRecords } = await import('../src/deep/shape');
    const shaped = shapeDeepRecords({
      raw: [{ kind: 'fetch', atMs: 100, method: 'GET', url: '/api/suggest?q=a' }],
      baseline: [{ method: 'GET', url: 'http://localhost:8765/api/suggest', status: 404, atMs: 105 }],
      tokens: [],
      pageUrl: 'http://localhost:8765/',
      capped: false,
    });
    expect(shaped.calls).toHaveLength(1);
    expect(shaped.calls[0]?.url).toBe('http://localhost:8765/api/suggest');
    expect(shaped.calls[0]?.status).toBe(404);
  });
});
