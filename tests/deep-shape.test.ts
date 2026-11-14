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
