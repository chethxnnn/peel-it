import type { CallLink } from '../netmode/link';
import type { NetCall, NetConsole, NetInteraction, NetUiChange } from '../netmode/types';
import { buildApiMap, endpointLabel, type Endpoint } from './api-map';
import { findCauses, type Cause } from './causes';
import { authFlows, dataDeps } from './flow';
import { rpcKind } from './graphql';
import { toTypeScript } from './schema';
import { buildStory } from './story';

/**
 * Markdown sections shared by the Network, Debug, Combined and Raw
 * files (pure, v1.0). Each returns lines; the renderers decide order.
 */

export function fenced(content: string, lang = ''): string {
  let ticks = '```';
  while (content.includes(ticks)) ticks += '`';
  return `${ticks}${lang}\n${content}\n${ticks}`;
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

export function relTime(t: number, start: number): string {
  return `+${((t - start) / 1000).toFixed(2)}s`;
}

export function storySection(
  calls: NetCall[],
  interactions: NetInteraction[],
  ui: NetUiChange[],
  consoleRows: NetConsole[],
  links: CallLink[],
  start: number,
): string[] {
  const story = buildStory(calls, interactions, ui, consoleRows, links);
  const out: string[] = [];
  if (story.lines.length === 0) out.push('_No user action was recorded._');
  story.lines.forEach((l, i) => out.push(`${i + 1}. **${relTime(l.t, start)}** ${l.text}`));
  if (story.background) {
    out.push('');
    out.push(story.background);
  }
  const measured = links.filter((l) => l.confidence === 'measured').length;
  const inferred = links.filter((l) => l.confidence === 'inferred').length;
  if (measured + inferred > 0) {
    out.push('');
    out.push(
      `_Trigger confidence: ${measured} call${measured === 1 ? '' : 's'} **measured** (sent while the page handled the action, no async hop), ${inferred} **inferred** (latest action before the call, through an await, promise or timer)._`,
    );
  }
  return out;
}

function statusSummary(ep: Endpoint): string {
  return Object.entries(ep.statuses)
    .map(([k, v]) => (v > 1 ? `${k} x${v}` : k))
    .join(', ');
}

function params(list: { name: string; examples: string[] }[]): string {
  return list
    .slice(0, 12)
    .map((p) => `\`${p.name}\`${p.examples[0] !== undefined ? ` (e.g. ${p.examples[0].slice(0, 40)})` : ''}`)
    .join(', ');
}

export function apiMapSection(calls: NetCall[], pageUrl: string, withTypes: boolean): { lines: string[]; endpoints: Endpoint[] } {
  const eps = buildApiMap(calls, pageUrl, true);
  const out: string[] = [];
  if (eps.length === 0) {
    out.push('_No API calls (fetch, XHR, WebSocket, server-sent events or JSON) were recorded._');
    return { lines: out, endpoints: eps };
  }
  const kinds = new Map<string, number>();
  const bySeq = new Map(calls.map((c) => [c.seq, c]));
  for (const ep of eps) {
    const c = bySeq.get(ep.seqs[0] ?? -1);
    if (c) kinds.set(rpcKind(c), (kinds.get(rpcKind(c)) ?? 0) + 1);
  }
  out.push(
    `${eps.length} endpoint${eps.length === 1 ? '' : 's'} from ${calls.filter((c) => eps.some((e) => e.seqs.includes(c.seq))).length} calls. API style: ${[...kinds.entries()].map(([k, n]) => `${k} (${n})`).join(', ')}. Paths are templated by shape: numbers become {id}, UUIDs {uuid}, long hashes {hash}.`,
  );
  out.push('');
  out.push('| Endpoint | Calls | Status | Avg time | Inputs | Auth | Example |');
  out.push('|---|---|---|---|---|---|---|');
  for (const ep of eps) {
    const inputs = [
      ep.pathParams.length > 0 ? `path: ${params(ep.pathParams)}` : '',
      ep.query.length > 0 ? `query: ${params(ep.query)}` : '',
      ep.bodyFields.length > 0 ? `body: ${params(ep.bodyFields)}` : '',
    ]
      .filter(Boolean)
      .join('; ');
    out.push(
      `| ${cell(endpointLabel(ep))} | ${ep.seqs.length} | ${cell(statusSummary(ep))} | ${ep.avgMs !== null ? `${Math.round(ep.avgMs)} ms` : '-'} | ${cell(inputs || '-')} | ${cell(ep.auth.join(', ') || '-')} | ${ep.exampleSeq !== null ? `[#${ep.exampleSeq}](#call-${ep.exampleSeq})` : '-'} |`,
    );
  }
  if (withTypes) {
    const typed = eps.filter((e) => e.responseSchema !== null).slice(0, 25);
    if (typed.length > 0) {
      out.push('');
      out.push('**Response shapes** (TypeScript, inferred from every recorded response of each endpoint; `?` = missing in at least one response)');
      out.push('');
      for (const ep of typed) {
        out.push(`- ${endpointLabel(ep)} (${ep.seqs.length} sample${ep.seqs.length === 1 ? '' : 's'})`);
        out.push('');
        out.push(fenced(toTypeScript(`${ep.operation?.name ?? `${ep.method.toLowerCase()} ${ep.template}`} response`, ep.responseSchema as NonNullable<Endpoint['responseSchema']>), 'ts'));
        out.push('');
      }
    }
  }
  return { lines: out, endpoints: eps };
}

export function flowSection(calls: NetCall[]): string[] {
  const out: string[] = [];
  const flows = authFlows(calls);
  if (flows.length === 0) out.push('_No cookie, Authorization, API key or CSRF header was sent._');
  else {
    out.push('Credentials are followed by fingerprint (a 6-hex hash of the value); the values themselves are not in this file unless the recording kept secrets.');
    out.push('');
    for (const f of flows.slice(0, 15)) {
      const src = f.source ? `comes from **#${f.source.seq}** (${f.source.where})` : 'was already set when recording started (no call in this recording returned it)';
      const used = f.usedBy.slice(0, 12).map((s) => `#${s}`).join(', ');
      out.push(`- **${f.carrier}** \`#${f.fp}\` ${src} and is sent by ${f.usedBy.length} call${f.usedBy.length === 1 ? '' : 's'}: ${used}${f.usedBy.length > 12 ? ', ...' : ''}`);
    }
  }
  const deps = dataDeps(calls);
  if (deps.length > 0) {
    out.push('');
    out.push('**Data dependencies** - a value one response returned that a later request sent back (so the later call needs the earlier one first):');
    out.push('');
    for (const d of deps.slice(0, 30)) {
      const secretish = /token|secret|session|auth|key|csrf|password/i.test(d.field) || /^eyJ/.test(d.value);
      out.push(`- #${d.from} \`${d.field}\` -> #${d.to} (${d.where})${secretish ? '' : `: \`${d.value}\``}`);
    }
  }
  return out;
}

export function consoleSection(rows: NetConsole[], start: number, limit = 200): string[] {
  const out: string[] = [];
  const kept = rows.filter((r) => !r.ignored);
  const ignored = rows.filter((r) => r.ignored);
  if (kept.length === 0) out.push('_No console error, warning, exception, browser log entry or issue was recorded._');
  for (const r of kept.slice(0, limit)) {
    const where = r.url ? ` at ${r.url}${r.line !== null ? `:${r.line}${r.column !== null ? `:${r.column}` : ''}` : ''}` : '';
    out.push(`- **${relTime(r.t, start)}** ${r.level.toUpperCase()} (${r.kind}${r.source && r.source !== r.kind ? `, ${r.source}` : ''})${where}`);
    out.push('');
    out.push(fenced(r.text.slice(0, 3000), 'text'));
    if (r.stack.length > 0) {
      out.push('');
      out.push(fenced(r.stack.join('\n'), 'text'));
    }
    out.push('');
  }
  if (kept.length > limit) out.push(`_${kept.length - limit} more entries are in the raw export._`);
  if (ignored.length > 0) {
    out.push('');
    out.push(`<details><summary>${ignored.length} entr${ignored.length === 1 ? 'y' : 'ies'} filtered as third-party noise (extensions, ads, analytics) - kept here, not deleted</summary>`);
    out.push('');
    for (const r of ignored.slice(0, 50)) out.push(`- ${relTime(r.t, start)} ${r.level} ${r.text.split('\n')[0]?.slice(0, 160) ?? ''}${r.url ? ` (${r.url.slice(0, 80)})` : ''}`);
    out.push('');
    out.push('</details>');
  }
  return out;
}

export function causesSection(causes: Cause[]): string[] {
  const out: string[] = [];
  if (causes.length === 0) {
    out.push('_No rule matched: no failed call, error response, exception or known warning pattern was recorded._');
    return out;
  }
  causes.slice(0, 12).forEach((c, i) => {
    out.push(`### ${i + 1}. ${c.title}`);
    out.push(`- **Confidence:** ${c.confidence}${c.confidence === 'measured' ? ' (the recorded facts show it directly)' : c.confidence === 'likely' ? ' (two recorded facts line up)' : ' (a pattern worth checking)'} · rule \`${c.rule}\``);
    for (const e of c.evidence) out.push(`- ${e}`);
    out.push(`- **How to confirm:** ${c.confirm}`);
    out.push('');
  });
  return out;
}

export { findCauses };
