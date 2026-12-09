import type { NetCall, NetInteraction, NetUiChange } from '../netmode/types';

/**
 * v1.2 OData (SAP Gateway, CAP, any OData v2 / v4 service). The daily
 * job this serves: "which backend field is shown where, and which field
 * does this input write". Peel It reads the service's $metadata (labels,
 * types, keys), the entity rows in responses, and what the page shows,
 * and writes a field-to-UI-label table.
 */

// -- service roots ------------------------------------------------------------

/** The service root ("https://host/sap/opu/odata/sap/ZSB_X/") of an OData URL, or null. */
export function odataServiceRoot(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const path = u.pathname;
  const meta = /^(.*?\/)\$(metadata|batch)\b/.exec(path);
  if (meta) return `${u.origin}${meta[1]}`;
  const sap = /^(.*?\/sap\/opu\/odata4?\/[^/]+\/[^/]+(?:\/[^/]+\/\d{4})?\/)/i.exec(path.endsWith('/') ? path : `${path}/`);
  if (sap) return `${u.origin}${sap[1]}`;
  const gen = /^(.*?\/odata\/(?:v\d\/)?[^/]+\/)/i.exec(path.endsWith('/') ? path : `${path}/`);
  if (gen) return `${u.origin}${gen[1]}`;
  return null;
}

function json(text: string | null): unknown {
  if (text === null || text === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Looks like an OData payload: v2 { d: ... } with __metadata, or v4 @odata.context. */
export function isODataBody(body: unknown): boolean {
  if (body === null || typeof body !== 'object') return false;
  const o = body as Record<string, unknown>;
  if ('@odata.context' in o) return true;
  const d = o['d'];
  if (d !== null && typeof d === 'object') {
    const dd = d as Record<string, unknown>;
    if ('__metadata' in dd) return true;
    const rows = dd['results'];
    if (Array.isArray(rows) && rows.some((r) => r !== null && typeof r === 'object' && '__metadata' in (r as object))) return true;
  }
  return false;
}

export function isODataCall(c: NetCall): boolean {
  return odataServiceRoot(c.url) !== null || isODataBody(json(c.responseBase64 ? null : c.responseBody));
}

// -- $metadata ---------------------------------------------------------------

export interface MetaProperty {
  name: string;
  type: string;
  label: string | null;
  key: boolean;
  maxLength: string | null;
  nullable: boolean;
}

export interface MetaEntity {
  name: string;
  properties: MetaProperty[];
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name.replace(':', '\\:')}="([^"]*)"`).exec(tag);
  return m ? (m[1] as string).replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : null;
}

/** Entity types, properties, keys and sap:label from an EDMX document (regex, no DOM). */
export function parseMetadata(xml: string): MetaEntity[] {
  const out: MetaEntity[] = [];
  for (const m of xml.matchAll(/<EntityType\b([^>]*)>([\s\S]*?)<\/EntityType>/g)) {
    const name = attr(m[1] ?? '', 'Name');
    if (name === null) continue;
    const body = m[2] ?? '';
    const keys = new Set([...body.matchAll(/<PropertyRef\b[^>]*Name="([^"]+)"/g)].map((k) => k[1] as string));
    const properties: MetaProperty[] = [];
    for (const p of body.matchAll(/<Property\b([^>]*?)\/?>/g)) {
      const tag = p[1] ?? '';
      const pn = attr(tag, 'Name');
      if (pn === null) continue;
      properties.push({
        name: pn,
        type: attr(tag, 'Type') ?? '',
        label: attr(tag, 'sap:label') ?? attr(tag, 'sap:quickinfo'),
        key: keys.has(pn),
        maxLength: attr(tag, 'MaxLength'),
        nullable: attr(tag, 'Nullable') !== 'false',
      });
    }
    // v4 annotations: <Annotations Target="NS.Type/Prop"><Annotation Term="Common.Label" String="..."/>
    out.push({ name, properties });
  }
  for (const a of xml.matchAll(/<Annotations\b[^>]*Target="[^"]*?\.([^."/]+)\/([^"/]+)"[^>]*>([\s\S]*?)<\/Annotations>/g)) {
    const label = /Term="(?:Common|com\.sap\.vocabularies\.Common\.v1)\.Label"[^>]*String="([^"]*)"/.exec(a[3] ?? '');
    if (!label) continue;
    const prop = out.find((e) => e.name === a[1])?.properties.find((p) => p.name === a[2]);
    if (prop && prop.label === null) prop.label = label[1] as string;
  }
  return out;
}

// -- entity rows in responses ---------------------------------------------------

export interface EntityFields {
  entity: string;
  /** field -> up to 3 example values (strings), in first-seen order */
  fields: Map<string, string[]>;
  calls: number[];
}

function entityNameOf(url: string, row: Record<string, unknown> | null): string {
  const meta = row?.['__metadata'] as { type?: string } | undefined;
  if (meta?.type) return meta.type.split('.').pop() ?? meta.type;
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean).pop() ?? 'Entity';
    return decodeURIComponent(seg).replace(/\(.*$/, '');
  } catch {
    return 'Entity';
  }
}

function rowsOf(body: unknown): Record<string, unknown>[] {
  if (body === null || typeof body !== 'object') return [];
  const o = body as Record<string, unknown>;
  const d = o['d'];
  if (d !== null && typeof d === 'object') {
    const rows = (d as Record<string, unknown>)['results'];
    if (Array.isArray(rows)) return rows.filter((r): r is Record<string, unknown> => r !== null && typeof r === 'object');
    return [d as Record<string, unknown>];
  }
  const v = o['value'];
  if (Array.isArray(v)) return v.filter((r): r is Record<string, unknown> => r !== null && typeof r === 'object');
  if ('@odata.context' in o) return [o];
  return [];
}

function scalar(v: unknown): string | null {
  if (typeof v === 'string') {
    const date = /^\/Date\((-?\d+)(?:[+-]\d+)?\)\/$/.exec(v);
    if (date) return new Date(Number(date[1])).toISOString().slice(0, 10);
    return v;
  }
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return null;
}

export function entityFields(calls: NetCall[]): EntityFields[] {
  const by = new Map<string, EntityFields>();
  for (const c of calls) {
    if (c.method !== 'GET' || c.responseBase64) continue;
    const body = json(c.responseBody);
    if (!isODataBody(body) && odataServiceRoot(c.url) === null) continue;
    const rows = rowsOf(body);
    for (const row of rows.slice(0, 50)) {
      const name = entityNameOf(c.url, row);
      let e = by.get(name);
      if (e === undefined) {
        e = { entity: name, fields: new Map(), calls: [] };
        by.set(name, e);
      }
      if (!e.calls.includes(c.seq)) e.calls.push(c.seq);
      for (const [k, v] of Object.entries(row)) {
        if (k.startsWith('__') || k.startsWith('@')) continue;
        const s = scalar(v);
        if (s === null) continue;
        const list = e.fields.get(k) ?? [];
        if (s !== '' && !list.includes(s) && list.length < 3) list.push(s);
        e.fields.set(k, list);
      }
    }
  }
  return [...by.values()];
}

// -- UI labels ------------------------------------------------------------------

export interface UiPair {
  label: string;
  value: string;
}

/** A short, FNV-1a hash of a typed value, so inputs can be matched to payload fields without keeping what was typed. */
export function valueHash(value: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

export interface FieldMapping {
  entity: string;
  field: string;
  backendLabel: string | null;
  type: string | null;
  example: string;
  uiLabel: string | null;
  /** 'shown' (displayed value matched), 'input' (typed value sent in a write), or 'not on screen'. */
  how: 'shown' | 'input' | 'not on screen';
  key: boolean;
}

const TRIVIAL = /^(true|false|0|1|x|-|null|0\.00|0\.000)$/i;

export function mapFields(
  calls: NetCall[],
  ui: NetUiChange[],
  interactions: NetInteraction[],
  metadata: MetaEntity[] = [],
  max = 80,
): FieldMapping[] {
  const ents = entityFields(calls);
  const pairs = ui.flatMap((u) => u.pairs ?? []);
  const shown = new Map<string, Map<string, number>>();
  for (const p of pairs) {
    const v = p.value.trim();
    if (v === '' || p.label.trim() === '') continue;
    const m = shown.get(v) ?? new Map<string, number>();
    m.set(p.label, (m.get(p.label) ?? 0) + 1);
    shown.set(v, m);
  }
  const best = (v: string): string | null => {
    const m = shown.get(v.trim()) ?? shown.get(`#${valueHash(v.trim())}`);
    if (m === undefined) return null;
    return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  // Writes: payload field values matched to typed values by hash.
  const typed = new Map<string, string>();
  for (const i of interactions) {
    const it = i as NetInteraction & { valueHash?: string; fieldLabel?: string };
    if (it.valueHash && it.fieldLabel) typed.set(it.valueHash, it.fieldLabel);
  }
  const writes = new Map<string, string>();
  for (const c of calls) {
    if (!/^(POST|PUT|PATCH|MERGE|DELETE)$/i.test(c.method)) continue;
    const body = json(c.requestBody);
    const rows = body !== null && typeof body === 'object' ? [body as Record<string, unknown>, ...rowsOf(body)] : [];
    for (const row of rows) {
      for (const [k, v] of Object.entries(row)) {
        const s = scalar(v);
        if (s === null || s === '') continue;
        const label = typed.get(valueHash(s));
        if (label) writes.set(k, label);
      }
    }
  }
  const metaProp = (entity: string, field: string): MetaProperty | undefined =>
    metadata.find((e) => e.name === entity || entity.startsWith(e.name) || e.name.startsWith(entity))?.properties.find((p) => p.name === field) ??
    metadata.flatMap((e) => e.properties).find((p) => p.name === field);
  const out: FieldMapping[] = [];
  for (const e of ents) {
    for (const [field, examples] of e.fields) {
      const mp = metaProp(e.entity, field);
      let uiLabel: string | null = null;
      let how: FieldMapping['how'] = 'not on screen';
      for (const ex of examples) {
        if (TRIVIAL.test(ex) || ex.length < 2) continue;
        const l = best(ex);
        if (l !== null) {
          uiLabel = l;
          how = 'shown';
          break;
        }
      }
      if (uiLabel === null && writes.has(field)) {
        uiLabel = writes.get(field) as string;
        how = 'input';
      }
      out.push({ entity: e.entity, field, backendLabel: mp?.label ?? null, type: mp?.type ?? null, example: examples[0] ?? '', uiLabel, how, key: mp?.key ?? false });
    }
  }
  // Mapped rows first, then keys, then the rest.
  const rank = (m: FieldMapping): number => (m.how === 'shown' ? 0 : m.how === 'input' ? 1 : m.key ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b)).slice(0, max);
}

function cell(s: string | null, n = 40): string {
  if (s === null || s === '') return '-';
  const t = s.replace(/\s+/g, ' ').replace(/\|/g, '\\|').replace(/`/g, "'");
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

export function renderFieldMap(rows: FieldMapping[], services: string[], metaFound: number): string {
  if (rows.length === 0 && services.length === 0) return '';
  const mapped = rows.filter((r) => r.how !== 'not on screen').length;
  const L = [
    '## OData field map',
    '',
    `Services: ${services.length > 0 ? services.map((s) => `\`${s}\``).join(', ') : 'none detected by URL'} · $metadata read for ${metaFound} of ${services.length}.`,
    `${mapped} of ${rows.length} fields were matched to a label on screen ("shown": the value was displayed next to that label; "input": the value typed there was sent in a write). "not on screen" means the backend sent it but this session never displayed it.`,
    '',
    '| Entity | Field | Backend label | Type | Example | UI label | How |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const r of rows) {
    L.push(`| ${cell(r.entity, 30)} | \`${r.field}\`${r.key ? ' 🔑' : ''} | ${cell(r.backendLabel)} | ${cell(r.type, 18)} | ${cell(r.example, 28)} | ${cell(r.uiLabel)} | ${r.how} |`);
  }
  return L.join('\n');
}

/** Everything the MD needs, from a session's calls. */
export function odataSection(calls: NetCall[], ui: NetUiChange[], interactions: NetInteraction[]): string {
  const odata = calls.filter(isODataCall);
  if (odata.length === 0) return '';
  const services = [...new Set(odata.map((c) => odataServiceRoot(c.url)).filter((s): s is string => s !== null))];
  const metaCalls = calls.filter((c) => /\$metadata\b/.test(c.url) && !c.responseBase64 && (c.responseBody ?? '').includes('EntityType'));
  const metadata = metaCalls.flatMap((c) => parseMetadata(c.responseBody ?? ''));
  const metaRoots = new Set(metaCalls.map((c) => odataServiceRoot(c.url)));
  return renderFieldMap(mapFields(calls, ui, interactions, metadata), services, services.filter((s) => metaRoots.has(s)).length);
}
