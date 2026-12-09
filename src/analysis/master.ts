import { odataSection } from './odata';
import { bodyValues } from '../netmode/link';
import { renderNetworkMd } from '../netmode/render';
import { renderDebugMd } from '../netmode/render-debug';
import type { NetBundle } from '../netmode/render';
import type { NetCall } from '../netmode/types';

/**
 * Combined mode Master File (pure, v1.0): the recording's bug report
 * (story, causes, API map, console, failed calls) plus every component
 * the user peeled while it ran, and the link between them: which calls
 * delivered the text and numbers each component shows.
 *
 * The link is content provenance, not timing: a value that appears in
 * a response body AND in the component's DOM digest is evidence that
 * the call fed the component.
 */

export interface LinkedPeel {
  jobId: string;
  title: string;
  at: number;
  markdown: string;
  /** The component's DOM digest text (what it shows). */
  digest: string;
}

export interface PeelSource {
  call: NetCall;
  matched: string[];
}

function norm(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Calls whose response values appear in the component (pure). */
export function sourcesFor(peel: LinkedPeel, calls: NetCall[]): PeelSource[] {
  const hay = norm(peel.digest);
  if (hay.length === 0) return [];
  const out: PeelSource[] = [];
  for (const call of calls) {
    if (call.responseBody === null || call.status === null || call.status >= 400) continue;
    const vals = bodyValues(call.responseBody, call.mimeType).filter((v) => v.length >= 4 && hay.includes(norm(v)));
    if (vals.length > 0) out.push({ call, matched: vals.slice(0, 6) });
  }
  return out.sort((a, b) => b.matched.length - a.matched.length).slice(0, 12);
}

function path(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`.slice(0, 90);
  } catch {
    return url.slice(0, 90);
  }
}

/** Shift every markdown heading down by `by` levels (pure). */
export function demote(md: string, by: number): string {
  let fence = false;
  return md
    .split('\n')
    .map((line) => {
      if (/^\s*```/.test(line)) fence = !fence;
      if (fence) return line;
      const m = /^(#{1,6})\s/.exec(line);
      if (!m) return line;
      const level = Math.min(6, (m[1] as string).length + by);
      return `${'#'.repeat(level)}${line.slice((m[1] as string).length)}`;
    })
    .join('\n');
}

function part3(bundle: NetBundle, peels: LinkedPeel[]): string[] {
  const L: string[] = ['## Part 3: Where each component gets its data', ''];
  if (peels.length === 0) {
    L.push('No component was peeled during this recording. Press **Peel** on the live bar while Record runs to link one.', '');
  }
  for (const p of peels) {
    const src = sourcesFor(p, bundle.calls);
    L.push(`### ${p.title}`, '');
    if (src.length === 0) {
      L.push('No recorded response contains text this component shows. Its content is static, rendered by the server in the page HTML before recording, or came from a call outside the recording.', '');
      continue;
    }
    L.push('| Call | Status | Values it shares with the component |', '|---|---|---|');
    for (const s of src) {
      L.push(`| \`${s.call.method} ${path(s.call.url)}\` (#${s.call.seq}) | ${s.call.status ?? ''} | ${s.matched.map((v) => `\`${v.replace(/\|/g, '\\|').slice(0, 40)}\``).join(', ')} |`);
    }
    L.push('');
  }
  return L;
}

/** One markdown section (heading line through the next heading of the same or higher level). */
export function mdSection(md: string, startsWith: string): string | null {
  const lines = md.split('\n');
  const i = lines.findIndex((l) => l.startsWith(startsWith));
  if (i < 0) return null;
  const level = (/^(#+)/.exec(lines[i] ?? '')?.[1] ?? '#').length;
  let j = lines.length;
  for (let k = i + 1; k < lines.length; k++) {
    const m = /^(#+)\s/.exec(lines[k] ?? '');
    if (m && (m[1] as string).length <= level) {
      j = k;
      break;
    }
  }
  return lines.slice(i, j).join('\n').trim();
}

/**
 * The short report (v1.1, about 3 KB): what an AI needs first. When anything
 * failed it leads with the bug (verdict, steps, causes); otherwise with the
 * API map. Linked components get their data-source table. The full report has
 * every call, body and component file.
 */
export function renderShortReport(bundle: NetBundle, peels: LinkedPeel[]): string {
  const host = (() => {
    try {
      return new URL(bundle.meta.pageUrl).host;
    } catch {
      return bundle.meta.pageUrl;
    }
  })();
  const problems = (bundle.meta.counts.errors ?? 0) + (bundle.meta.counts.failed ?? 0);
  const L: string[] = [`# Report: ${bundle.meta.title || host}`, ''];
  L.push(
    `> Short edition from Peel It. ${problems > 0 ? `Something failed (${problems} problem${problems === 1 ? '' : 's'}), so the bug comes first.` : 'Nothing failed, so this leads with the API map.'} Ask the user for the full report if you need every call, body or component file.`,
    '',
  );
  if (problems > 0) {
    const bug = renderDebugMd(bundle);
    for (const h of ['## 1. Verdict', '## 2. Steps to reproduce', '## 4. Likely causes, ranked']) {
      const sec = mdSection(bug, h);
      if (sec) L.push(sec, '');
    }
  } else {
    const net = renderNetworkMd(bundle, { length: 'short' });
    for (const h of ['## A. What happened', '## B. API map', '## C. Auth and data flow']) {
      const sec = mdSection(net, h);
      if (sec) L.push(sec, '');
    }
  }
  const odata = odataSection(bundle.calls, [...bundle.ui, ...(bundle.labels ?? [])], bundle.interactions);
  if (odata !== '') L.push(odata, '');
  if (peels.length > 0) L.push(...part3(bundle, peels));
  return L.join('\n');
}

export function renderMasterMd(bundle: NetBundle, peels: LinkedPeel[]): string {
  const L: string[] = [];
  const host = (() => {
    try {
      return new URL(bundle.meta.pageUrl).host;
    } catch {
      return bundle.meta.pageUrl;
    }
  })();
  L.push(`# Full report: ${bundle.meta.title || host}`, '');
  L.push(
    `> One recording of ${host} with ${peels.length} peeled component${peels.length === 1 ? '' : 's'}. Part 1 is what the page did (network, console, causes). Part 2 is each component, measured. Part 3 ties them together: which calls fed which component, proven by matching values.`,
    '',
  );
  L.push('## Contents', '', '1. [Part 1: The recording](#part-1-the-recording)', '2. [Part 2: Components](#part-2-components)', '3. [Part 3: Where each component gets its data](#part-3-where-each-component-gets-its-data)', '');

  const odata = odataSection(bundle.calls, [...bundle.ui, ...(bundle.labels ?? [])], bundle.interactions);
  if (odata !== '') L.push(odata, '');

  L.push(...part3(bundle, peels));

  L.push('## Part 1: The recording', '');
  L.push(demote(renderDebugMd(bundle), 2), '');

  L.push('## Part 2: Components', '');
  for (const p of peels) {
    L.push(`### Component: ${p.title}`, '');
    L.push(demote(p.markdown, 3), '');
  }
  return L.join('\n');
}
