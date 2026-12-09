import { describe, expect, it } from 'vitest';
import { toPlaywright, toTypes, uniqueTypeName, urlGlob } from '../src/analysis/exports';
import { cssRadius, prettyRadius } from '../src/shared/radius';
import { RECIPES, runRecipes } from '../src/capture/recipes';
import { pickRegionCalls, regionTokens, renderRegionCalls } from '../src/analysis/region-calls';
import { mapFields, odataSection, odataServiceRoot, parseMetadata, valueHash } from '../src/analysis/odata';
import type { NetCall, NetInteraction, NetSessionMeta, NetUiChange } from '../src/netmode/types';

// All fixtures are invented (no values from any real system).
function call(over: Partial<NetCall>): NetCall {
  return {
    sessionId: 's', requestId: 'r', seq: 1, url: 'https://app.test/api/x', method: 'GET', type: 'Fetch',
    startedAt: 10_000, endedAt: 10_100, status: 200, statusText: 'OK', protocol: 'h2', remoteAddress: null,
    mimeType: 'application/json', requestHeaders: [], responseHeaders: [], requestBody: null,
    responseBody: '{}', responseBase64: false, responseNote: null, encodedBytes: 1, decodedBytes: 1, cache: null,
    timing: null, durationMs: 100, initiator: null, redirects: [], failed: null, pageUrl: 'https://app.test/', ...over,
  };
}
const target = (over: Partial<NonNullable<NetInteraction['target']>> = {}): NonNullable<NetInteraction['target']> => ({
  label: 'input', selector: 'div > div:nth-of-type(2) > input.w-full', role: null, text: '', rect: { x: 0, y: 0, width: 1, height: 1 }, html: '', ...over,
});
function act(over: Partial<NetInteraction>): NetInteraction {
  return { sessionId: 's', t: 1, kind: 'click', target: target(), value: null, key: null, pageUrl: 'https://app.test/', ...over };
}
const meta: NetSessionMeta = {
  kind: 'net', id: 's', tabId: 1, status: 'done', startedAt: new Date(0).toISOString(), endedAt: new Date(1).toISOString(),
  pageUrl: 'https://login.test/start?state=abc', title: 'Demo', options: { filter: '', scope: 'all', reload: false, includeSecrets: false, mode: 'combined' },
  counts: { calls: 0, ignored: 0, bytes: 0, interactions: 0, uiChanges: 0 }, recent: [], mdFileName: null, mdBytes: null, error: null,
};

describe('repro (v1.2)', () => {
  it('uses sturdy locators, masks typed values, strips URL queries and drops repeated fills', () => {
    const spec = toPlaywright(meta, [
      act({ t: 1, kind: 'navigate', target: null, pageUrl: 'https://idp.test/oauth2/authorize?state=x&nonce=y' }),
      act({ t: 2, kind: 'input', value: '<typed: 14 chars>', target: target({ locator: 'page.getByLabel("Email", { exact: true })' }) }),
      act({ t: 3, kind: 'input', value: '<withheld>', target: target({ selector: 'input#pw' }) }),
      act({ t: 4, kind: 'input', value: '<withheld>', target: target({ selector: 'input#pw' }) }),
      act({ t: 5, kind: 'click', target: target({ locator: 'page.getByRole("button", { name: "Save", exact: true })' }) }),
    ]);
    expect(spec).toContain('page.waitForURL("https://idp.test/oauth2/authorize**")');
    expect(spec).toContain('page.getByLabel("Email", { exact: true }).fill(process.env.PEEL_INPUT_1');
    expect(spec).not.toContain('14 chars>")');
    expect(spec.match(/fill\(process.env.PEEL_SECRET/g)).toHaveLength(1);
    expect(spec).toContain('page.getByRole("button", { name: "Save", exact: true }).click()');
  });
  it('urlGlob keeps plain URLs', () => {
    expect(urlGlob('https://a.test/x/index.html')).toBe('https://a.test/x/index.html');
  });
});

describe('types (v1.2)', () => {
  it('names the same path on two hosts apart', () => {
    const used = new Set<string>();
    expect(uniqueTypeName('get /appconfig.json', '', used)).toBe('get /appconfig.json');
    expect(uniqueTypeName('get /appconfig.json', 'https://shell-abc123.apps.test', used)).toBe('get /appconfig.json abc123');
    const ts = toTypes(meta, [
      call({ seq: 1, url: 'https://login.test/appconfig.json', responseBody: '{"a":1}' }),
      call({ seq: 2, url: 'https://other-zz9.apps.test/appconfig.json', responseBody: '{"b":"x"}' }),
    ]);
    const names = [...ts.matchAll(/export (?:interface|type) (\w+)/g)].map((m) => m[1]);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('style facts (v1.2)', () => {
  it('prints pills as full', () => {
    expect(prettyRadius('2.68435e+07px')).toBe('full (9999px)');
    expect(prettyRadius('3.35544e+07px')).toBe('full (9999px)');
    expect(prettyRadius('8px')).toBe('8px');
    expect(cssRadius('9999px')).toBe('9999px /* full */');
  });
  it('finds Tailwind v4 in CSS and in JSX class strings', () => {
    const tw = RECIPES.filter((r) => r.id === 'tailwind');
    expect(runRecipes([{ name: 'index.css', text: '@layer theme,base,components,utilities;:root{--color-blue-500:oklch(.6 .2 260)}' }], tw)[0]?.status).toBe('found');
    expect(runRecipes([{ name: 'index.js', text: 'className:"flex items-center gap-2 px-4"' }], tw)[0]?.status).toBe('found');
    expect(runRecipes([{ name: 'index.js', text: 'const items = center; padding = 4' }], tw)[0]?.status).toBe('not-found');
  });
});

describe('region calls (v1.2)', () => {
  it('puts the call whose response feeds the region first', () => {
    const calls = [
      call({ seq: 1, url: 'https://app.test/api/a', responseBody: '{"x":"Nothing here"}', startedAt: 3 }),
      call({ seq: 2, url: 'https://app.test/api/b', responseBody: '{"status":"Awaiting Pickup","id":"DOC-4471"}', startedAt: 1 }),
      call({ seq: 3, url: 'https://app.test/app.js', type: 'Script', mimeType: 'text/javascript' }),
    ];
    const picked = pickRegionCalls(calls, 'div.card "Awaiting Pickup" DOC-4471');
    expect(picked.map((c) => c.seq)).toEqual([2, 1]);
    expect(picked[0]?.matched).toContain('DOC-4471');
    expect(regionTokens('a "Hello World" xy 12345')).toEqual(['Hello World', '12345']);
    expect(renderRegionCalls(picked, 'ended')).toContain('| 2 | GET | `https://app.test/api/b`');
  });
});

describe('OData (v1.2)', () => {
  it('finds service roots', () => {
    expect(odataServiceRoot('https://h.test/sap/opu/odata/sap/ZDEMO_SRV/OrderSet?$top=5')).toBe('https://h.test/sap/opu/odata/sap/ZDEMO_SRV/');
    expect(odataServiceRoot('https://h.test/sap/opu/odata/sap/ZDEMO_SRV/$metadata')).toBe('https://h.test/sap/opu/odata/sap/ZDEMO_SRV/');
    expect(odataServiceRoot('https://h.test/odata/v4/catalog/Books')).toBe('https://h.test/odata/v4/catalog/');
    expect(odataServiceRoot('https://h.test/api/items')).toBeNull();
  });
  const xml = `<edmx:Edmx><Schema Namespace="ZDEMO"><EntityType Name="Order" sap:content-version="1"><Key><PropertyRef Name="OrderId"/></Key>
    <Property Name="OrderId" Type="Edm.String" MaxLength="10" Nullable="false" sap:label="Order Number"/>
    <Property Name="Status" Type="Edm.String" sap:label="Order Status"/>
    <Property Name="Remark" Type="Edm.String" sap:label="Remark"/>
    <Property Name="Internal" Type="Edm.String"/></EntityType></Schema></edmx:Edmx>`;
  it('parses $metadata labels and keys', () => {
    const m = parseMetadata(xml);
    expect(m[0]?.name).toBe('Order');
    expect(m[0]?.properties.find((p) => p.name === 'OrderId')).toMatchObject({ key: true, label: 'Order Number', maxLength: '10', nullable: false });
  });
  it('maps fields to the labels shown and typed', () => {
    const rows = JSON.stringify({ d: { results: [{ __metadata: { type: 'ZDEMO.Order' }, OrderId: 'ORD-0001', Status: 'Open', Remark: '', Internal: 'zz' }] } });
    const calls = [
      call({ seq: 1, url: 'https://h.test/sap/opu/odata/sap/ZDEMO_SRV/OrderSet', responseBody: rows }),
      call({ seq: 2, url: 'https://h.test/sap/opu/odata/sap/ZDEMO_SRV/$metadata', mimeType: 'application/xml', responseBody: xml }),
      call({ seq: 3, method: 'MERGE', url: "https://h.test/sap/opu/odata/sap/ZDEMO_SRV/OrderSet('ORD-0001')", requestBody: '{"Remark":"leave at gate"}', responseBody: '' }),
    ];
    const ui: NetUiChange[] = [{ sessionId: 's', t: 1, label: 'div', selector: 'div', text: '', html: '', pageUrl: '', pairs: [{ label: 'Order No.', value: 'ORD-0001' }, { label: 'Status', value: 'Open' }] }];
    const typed = [act({ kind: 'input', value: '<typed: 13 chars>', fieldLabel: 'Delivery note', valueHash: valueHash('leave at gate') })];
    const map = mapFields(calls, ui, typed, parseMetadata(xml));
    expect(map.find((r) => r.field === 'OrderId')).toMatchObject({ uiLabel: 'Order No.', how: 'shown', backendLabel: 'Order Number', key: true });
    expect(map.find((r) => r.field === 'Remark')).toMatchObject({ uiLabel: 'Delivery note', how: 'input' });
    expect(map.find((r) => r.field === 'Internal')?.how).toBe('not on screen');
    const md = odataSection(calls, ui, typed);
    expect(md).toContain('## OData field map');
    expect(md).toContain('$metadata read for 1 of 1');
    expect(md).toContain('| Order | `OrderId` 🔑 | Order Number |');
  });
});
