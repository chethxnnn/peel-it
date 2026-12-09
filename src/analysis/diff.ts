import { buildApiMap, endpointLabel, type Endpoint } from './api-map';
import type { Schema } from './schema';
import type { NetCall, NetSessionMeta } from '../netmode/types';

/**
 * Session diff (pure, v1.0): compare two recordings of the same flow,
 * e.g. "works on staging" vs "broken on prod", or before vs after a
 * deploy. Reports endpoints added or gone, status changes, response
 * shape changes (fields added, removed, retyped) and timing shifts.
 */

export interface FieldChange {
  path: string;
  change: 'added' | 'removed' | 'type';
  from?: string;
  to?: string;
}

export interface EndpointDiff {
  label: string;
  statusFrom: string;
  statusTo: string;
  fields: FieldChange[];
  msFrom: number | null;
  msTo: number | null;
}

export interface SessionDiff {
  added: string[];
  removed: string[];
  changed: EndpointDiff[];
  same: number;
}

function typeName(s: Schema): string {
  const t = s.type;
  if (Array.isArray(t)) return [...t].sort().join('|');
  return t ?? 'unknown';
}

function flat(s: Schema | null | undefined, prefix = '', out = new Map<string, string>(), depth = 0): Map<string, string> {
  if (!s || depth > 8) return out;
  const t = typeName(s);
  if (t.includes('object') && s.properties) {
    for (const [k, v] of Object.entries(s.properties)) {
      const p = prefix ? `${prefix}.${k}` : k;
      out.set(p, typeName(v));
      flat(v, p, out, depth + 1);
    }
  } else if (t.includes('array') && s.items) {
    flat(s.items, `${prefix}[]`, out, depth + 1);
  }
  return out;
}

export function schemaChanges(a: Schema | null, b: Schema | null): FieldChange[] {
  const fa = flat(a);
  const fb = flat(b);
  const out: FieldChange[] = [];
  for (const [p, t] of fb) {
    if (!fa.has(p)) out.push({ path: p, change: 'added', to: t });
    else if (fa.get(p) !== t) out.push({ path: p, change: 'type', from: fa.get(p) as string, to: t });
  }
  for (const [p, t] of fa) if (!fb.has(p)) out.push({ path: p, change: 'removed', from: t });
  return out.slice(0, 40);
}

function statuses(ep: Endpoint): string {
  return Object.keys(ep.statuses).sort().join('/');
}

/** Key endpoints by method + template, ignoring the origin (staging vs prod). */
function keyOf(ep: Endpoint): string {
  return `${ep.method} ${ep.template}${ep.operation ? ` ${ep.operation.type} ${ep.operation.name}` : ''}`;
}

export function diffSessions(a: { meta: NetSessionMeta; calls: NetCall[] }, b: { meta: NetSessionMeta; calls: NetCall[] }): SessionDiff {
  const ma = new Map(buildApiMap(a.calls, a.meta.pageUrl).map((e) => [keyOf(e), e]));
  const mb = new Map(buildApiMap(b.calls, b.meta.pageUrl).map((e) => [keyOf(e), e]));
  const out: SessionDiff = { added: [], removed: [], changed: [], same: 0 };
  for (const [k, e] of mb) if (!ma.has(k)) out.added.push(endpointLabel(e));
  for (const [k, e] of ma) if (!mb.has(k)) out.removed.push(endpointLabel(e));
  for (const [k, eb] of mb) {
    const ea = ma.get(k);
    if (!ea) continue;
    const fields = schemaChanges(ea.responseSchema, eb.responseSchema);
    const sf = statuses(ea);
    const st = statuses(eb);
    const slow = ea.avgMs !== null && eb.avgMs !== null && eb.avgMs > ea.avgMs * 2 && eb.avgMs - ea.avgMs > 200;
    if (fields.length > 0 || sf !== st || slow) out.changed.push({ label: endpointLabel(eb), statusFrom: sf, statusTo: st, fields, msFrom: ea.avgMs, msTo: eb.avgMs });
    else out.same += 1;
  }
  return out;
}

export function renderDiffMd(a: NetSessionMeta, b: NetSessionMeta, d: SessionDiff): string {
  const L: string[] = [];
  L.push(`# Session diff`, '');
  L.push(`- **A:** ${a.title || a.pageUrl} (${a.startedAt}) ${a.pageUrl}`);
  L.push(`- **B:** ${b.title || b.pageUrl} (${b.startedAt}) ${b.pageUrl}`, '');
  L.push(`> ${d.added.length} endpoint(s) only in B, ${d.removed.length} only in A, ${d.changed.length} changed, ${d.same} the same. Origins are ignored, so staging and production compare cleanly.`, '');
  if (d.changed.length > 0) {
    L.push('## Changed', '');
    for (const c of d.changed) {
      L.push(`### ${c.label}`, '');
      if (c.statusFrom !== c.statusTo) L.push(`- Status: **${c.statusFrom}** → **${c.statusTo}**`);
      if (c.msFrom !== null && c.msTo !== null && Math.round(c.msFrom) !== Math.round(c.msTo)) L.push(`- Avg time: ${Math.round(c.msFrom)} ms → ${Math.round(c.msTo)} ms`);
      for (const f of c.fields) {
        if (f.change === 'added') L.push(`- \`${f.path}\` added (${f.to})`);
        if (f.change === 'removed') L.push(`- \`${f.path}\` removed (was ${f.from})`);
        if (f.change === 'type') L.push(`- \`${f.path}\` type ${f.from} → ${f.to}`);
      }
      L.push('');
    }
  }
  if (d.added.length > 0) L.push('## Only in B', '', ...d.added.map((x) => `- ${x}`), '');
  if (d.removed.length > 0) L.push('## Only in A', '', ...d.removed.map((x) => `- ${x}`), '');
  return L.join('\n');
}
