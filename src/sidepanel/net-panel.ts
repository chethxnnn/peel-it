import { fmtBytes, networkMdFileName, renderNetworkMd } from '../netmode/render';
import { renderDebugMd } from '../netmode/render-debug';
import { rawZip } from '../netmode/raw';
import { deleteSession, loadSession } from '../netmode/store';
import { NET_INDEX_KEY, netMetaKey, sessionMode, type NetCall, type NetSessionMeta } from '../netmode/types';
import { toCurl, toFetch, toHar, toOpenApi, toPlaywright, toPostman, toTypes } from '../analysis/exports';
import { buildApiMap, endpointLabel } from '../analysis/api-map';
import { diffSessions, renderDiffMd } from '../analysis/diff';
import { renderMasterMd, renderShortReport, type LinkedPeel } from '../analysis/master';
import { loadSettings } from '../shared/settings';
import { deliver, siteOf } from '../shared/output';
import { jobStorageKey, type CaptureJob } from '../shared/evidence';
import { copyBar, moreFiles, registerSource, type FeedEntry } from './feed';

/**
 * Side panel, Network mode half (v0.9.0): the live banner while a
 * session records, and one card per recording with the call list and
 * the actions (copy / download the Network MD, delete).
 */

const $ = <T extends Element>(selector: string): T => {
  const node = document.querySelector<T>(selector);
  if (node === null) throw new Error(`Peel It panel: missing ${selector}`);
  return node;
};

const ICON = {
  net: '<svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true"><path d="M2 6.5h9.5M8.5 3.5l3 3-3 3M16 11.5H6.5M9.5 8.5l-3 3 3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  copy: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.5 3.5v-.2A1.3 1.3 0 0 0 9.2 2H3.8A1.3 1.3 0 0 0 2.5 3.3v5.4a1.3 1.3 0 0 0 1.3 1.3h.2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  download: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 2.5v8M4.8 7.6 8 10.8l3.2-3.2M3 13.5h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  trash: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.2a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chevron: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

const callCache = new Map<string, NetCall[]>();
let allMetas: NetSessionMeta[] = [];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

function flash(button: HTMLButtonElement, ok: boolean, text?: string): void {
  button.classList.add(ok ? 'is-done' : 'is-failed');
  const label = button.querySelector('span');
  const before = label?.textContent ?? null;
  if (label && text) label.textContent = text;
  window.setTimeout(() => {
    button.classList.remove('is-done', 'is-failed');
    if (label && before !== null) label.textContent = before;
  }, 1400);
}

async function loadMetas(): Promise<NetSessionMeta[]> {
  const got = await chrome.storage.session.get(NET_INDEX_KEY);
  const ids = Array.isArray(got[NET_INDEX_KEY]) ? (got[NET_INDEX_KEY] as string[]) : [];
  if (ids.length === 0) return [];
  const metas = await chrome.storage.session.get(ids.map(netMetaKey));
  return ids
    .map((id) => metas[netMetaKey(id)] as NetSessionMeta | undefined)
    .filter((m): m is NetSessionMeta => m !== undefined)
    .reverse();
}

async function linkedPeels(meta: NetSessionMeta): Promise<LinkedPeel[]> {
  const list = meta.peels ?? [];
  if (list.length === 0) return [];
  const got = await chrome.storage.session.get(list.map((p) => jobStorageKey(p.jobId)));
  return list
    .map((p) => {
      const job = got[jobStorageKey(p.jobId)] as CaptureJob | undefined;
      return job?.markdown ? { ...p, markdown: job.markdown, digest: job.evidence.domDigest?.rendered ?? '' } : null;
    })
    .filter((x): x is LinkedPeel => x !== null);
}

/** Short edition (about 3 KB): the bug first when something failed, otherwise the API map. */
async function shortMd(meta: NetSessionMeta): Promise<string> {
  const data = await loadSession(meta.id);
  return renderShortReport({ meta, ...data }, await linkedPeels(meta));
}

/** The full file for a session's mode: full report, bug report or calls. */
async function buildMd(meta: NetSessionMeta): Promise<string> {
  const data = await loadSession(meta.id);
  const bundle = { meta, ...data };
  const mode = sessionMode(meta.options);
  const peels = await linkedPeels(meta);
  if (mode === 'combined' || peels.length > 0) return renderMasterMd(bundle, peels);
  if (mode === 'debug') return renderDebugMd(bundle);
  return renderNetworkMd(bundle, { length: 'short' });
}


async function save(meta: NetSessionMeta, data: BlobPart, type: string, suffix: string): Promise<void> {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const base = networkMdFileName(meta).replace(/\.md$/, '');
  try {
    await deliver(url, `${base}${suffix}`, { explicit: true, site: siteOf(meta.pageUrl) });
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

/** Every format a recording can become, on demand. */
function exportSheet(meta: NetSessionMeta): HTMLElement {
  const wrap = el('div', 'xsheet');
  const md = 'text/markdown;charset=utf-8';
  const json = 'application/json';
  const items: [string, string, () => Promise<void>][] = [
    ['Bug report', '.md for an AI agent', async () => save(meta, renderDebugMd({ meta, ...(await loadSession(meta.id)) }), md, '-bug-report.md')],
    ['Calls', 'short, fits a chat', async () => save(meta, renderNetworkMd({ meta, ...(await loadSession(meta.id)) }, { length: 'short' }), md, '.md')],
    ['Calls (full)', 'every byte', async () => save(meta, renderNetworkMd({ meta, ...(await loadSession(meta.id)) }), md, '-full.md')],
    ['HAR', 'DevTools, Charles', async () => save(meta, toHar(meta, (await loadSession(meta.id)).calls), json, '.har')],
    ['OpenAPI 3.1', 'spec of every endpoint', async () => save(meta, toOpenApi(meta, (await loadSession(meta.id)).calls), json, '-openapi.json')],
    ['TypeScript', 'types + Zod', async () => save(meta, toTypes(meta, (await loadSession(meta.id)).calls), 'text/plain', '-types.ts')],
    ['Postman', 'collection', async () => save(meta, toPostman(meta, (await loadSession(meta.id)).calls), json, '-postman.json')],
    ['Playwright', 'repro test', async () => save(meta, toPlaywright(meta, (await loadSession(meta.id)).interactions, meta.marks ?? []), 'text/plain', '-repro.spec.ts')],
    ['Raw zip', 'everything', async () => save(meta, rawZip({ meta, ...(await loadSession(meta.id)) }) as BlobPart, 'application/zip', '-raw.zip')],
  ];
  if ((meta.peels ?? []).length > 0 || sessionMode(meta.options) === 'combined') {
    items.unshift(['Full report', 'UI + network, linked', async () => save(meta, renderMasterMd({ meta, ...(await loadSession(meta.id)) }, await linkedPeels(meta)), md, '-master.md')]);
  }
  for (const [label, sub, run] of items) {
    const b = el('button', 'xbtn');
    b.type = 'button';
    b.append(el('b', '', label), el('span', '', sub));
    b.addEventListener('click', () => {
      b.classList.add('is-busy');
      void run().then(
        () => {
          b.classList.remove('is-busy');
          b.classList.add('is-done');
          window.setTimeout(() => b.classList.remove('is-done'), 1200);
        },
        () => {
          b.classList.remove('is-busy');
          b.classList.add('is-failed');
          window.setTimeout(() => b.classList.remove('is-failed'), 1400);
        },
      );
    });
    wrap.append(b);
  }
  return wrap;
}

/** API X-ray: the endpoints behind the page, each one copyable as code. */
function xray(meta: NetSessionMeta, calls: NetCall[]): HTMLElement {
  const eps = buildApiMap(calls, meta.pageUrl);
  const box = el('details', 'xray');
  const sum = el('summary', '', `API X-ray · ${eps.length} endpoint${eps.length === 1 ? '' : 's'}`);
  box.append(sum);
  if (eps.length === 0) {
    box.append(el('p', 'calls-empty', 'No API calls (JSON, GraphQL, RPC) in this recording.'));
    return box;
  }
  for (const ep of eps.slice(0, 60)) {
    const r = el('div', 'ep');
    const st = Object.keys(ep.statuses).sort().join(' ');
    const bad = Object.keys(ep.statuses).some((k) => Number(k) >= 400) || ep.failures > 0;
    r.append(el('span', 'call-method', ep.method), el('span', 'ep-path', endpointLabel(ep).replace(/^\S+\s/, '')), el('span', `call-status tone-${bad ? 'bad' : 'ok'}`, st || '…'));
    const meta2 = [
      `${ep.seqs.length}×`,
      ep.avgMs !== null ? `${Math.round(ep.avgMs)} ms` : '',
      ep.auth.length > 0 ? `auth: ${ep.auth.join(', ')}` : '',
      ep.query.length > 0 ? `query: ${ep.query.map((q) => q.name).join(', ')}` : '',
      ep.bodyFields.length > 0 ? `body: ${ep.bodyFields.map((q) => q.name).join(', ')}` : '',
    ].filter(Boolean);
    const sub = el('div', 'ep-sub', meta2.join(' · '));
    const acts = el('div', 'ep-acts');
    const example = calls.find((c) => c.seq === ep.exampleSeq) ?? calls.find((c) => c.seq === ep.seqs[0]);
    if (example) {
      for (const [label, fn] of [
        ['fetch()', toFetch],
        ['cURL', toCurl],
      ] as const) {
        const b = el('button', 'mini', label);
        b.type = 'button';
        b.addEventListener('click', () => {
          void navigator.clipboard.writeText(fn(example)).then(
            () => flash(b, true),
            () => flash(b, false),
          );
        });
        acts.append(b);
      }
    }
    const item = el('div', 'ep-item');
    item.append(r, sub, acts);
    box.append(item);
  }
  return box;
}

/** Compare this recording with another one (e.g. staging vs prod). */
function diffRow(meta: NetSessionMeta): HTMLElement | null {
  const others = allMetas.filter((m) => m.id !== meta.id && m.status === 'done');
  if (others.length === 0) return null;
  const row = el('div', 'diff-row');
  const sel = el('select', 'diff-select');
  for (const o of others) {
    const opt = el('option', '', `${o.title || host(o.pageUrl)} · ${new Date(o.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
    opt.value = o.id;
    sel.append(opt);
  }
  const go = el('button', 'btn btn-quiet', 'Compare');
  go.type = 'button';
  go.addEventListener('click', () => {
    const other = others.find((o) => o.id === sel.value);
    if (!other) return;
    void (async () => {
      const a = { meta: other, calls: (await loadSession(other.id)).calls };
      const b = { meta, calls: (await loadSession(meta.id)).calls };
      await save(meta, renderDiffMd(other, meta, diffSessions(a, b)), 'text/markdown;charset=utf-8', '-diff.md');
    })().then(
      () => flash(go, true),
      () => flash(go, false),
    );
  });
  row.append(el('span', 'diff-label', 'Compare with'), sel, go);
  return row;
}

function duration(meta: NetSessionMeta): string {
  const end = meta.endedAt !== null ? Date.parse(meta.endedAt) : Date.now();
  const s = Math.max(0, Math.round((end - Date.parse(meta.startedAt)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** The feed groups by site name, without port or www. */
function siteName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function host(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function statusTone(status: number | null, failed: string | null): string {
  if (failed !== null) return 'bad';
  if (status === null) return 'muted';
  if (status >= 500) return 'bad';
  if (status >= 400) return 'warn';
  if (status >= 300) return 'muted';
  return 'ok';
}

function callRows(calls: NetCall[], pageUrl: string): HTMLElement {
  const wrap = el('div', 'calls');
  if (calls.length === 0) {
    wrap.append(el('p', 'calls-empty', 'No call matched while recording.'));
    return wrap;
  }
  let origin = '';
  try {
    origin = new URL(pageUrl).origin;
  } catch {
    // ignore
  }
  for (const call of calls.slice(0, 80)) {
    const row = el('div', 'call');
    row.append(el('span', 'call-method', call.method));
    row.append(
      el('span', `call-status tone-${statusTone(call.status, call.failed)}`, call.failed !== null ? 'ERR' : String(call.status ?? '…')),
    );
    let path = call.url;
    try {
      const u = new URL(call.url);
      path = u.origin === origin ? `${u.pathname}${u.search}` : `${u.host}${u.pathname}${u.search}`;
    } catch {
      // keep
    }
    const p = el('span', 'call-path', path);
    p.title = call.url;
    row.append(p, el('span', 'call-size', fmtBytes(call.encodedBytes)));
    wrap.append(row);
  }
  if (calls.length > 80) wrap.append(el('p', 'calls-more', `+ ${calls.length - 80} more in the file`));
  return wrap;
}

/** The detail page body for one recording. */
async function recordingDetail(meta: NetSessionMeta): Promise<HTMLElement> {
  const body = el('div', 'detail detail-recording');
  if (meta.options.filter.trim() !== '') body.append(el('p', 'detail-note mono', `filter: ${meta.options.filter}`));
  if (meta.error !== null) body.append(el('p', 'card-error', meta.error));
  const facts = el('div', 'facts');
  const fact = (n: string, l: string, tone = ''): void => {
    const f = el('div', `fact ${tone}`);
    f.append(el('b', '', n), el('span', '', l));
    facts.append(f);
  };
  fact(String(meta.counts.calls), meta.counts.calls === 1 ? 'call' : 'calls');
  fact(String(meta.counts.errors ?? 0), 'errors', (meta.counts.errors ?? 0) > 0 ? 'tone-bad' : '');
  fact(String(meta.counts.failed ?? 0), 'failed', (meta.counts.failed ?? 0) > 0 ? 'tone-bad' : '');
  fact(fmtBytes(meta.counts.bytes), duration(meta));
  body.append(facts);
  if (meta.status !== 'recording' && meta.status !== 'stopping') {
    const s = await loadSettings();
    const base = networkMdFileName(meta).replace(/\.md$/, '');
    body.append(
      copyBar({
        short: () => shortMd(meta),
        full: () => buildMd(meta),
        fileName: (len) => `${base}${len === 'short' ? '-report' : '-full-report'}.md`,
        site: siteOf(meta.pageUrl),
        defaultLength: s.mdLength === 'full' ? 'full' : 'short',
        hint: {
          short: (meta.counts.errors ?? 0) + (meta.counts.failed ?? 0) > 0 ? 'the bug first' : 'the API map',
          full: (meta.peels?.length ?? 0) > 0 || sessionMode(meta.options) === 'combined' ? 'every call, body and component' : 'every call and body',
        },
      }),
    );
    if (meta.mdFileName !== null) {
      body.append(el('p', 'fine-print', `Saved as ${meta.mdFileName}${meta.mdBytes !== null ? ` (${fmtBytes(meta.mdBytes)})` : ''}.`));
    }
    const extra = el('div', 'more-files-body');
    extra.append(exportSheet(meta));
    const d = diffRow(meta);
    if (d) extra.append(d);
    body.append(moreFiles(extra));
  } else {
    body.append(el('p', 'fine-print', 'Recording. Use the page; calls appear here when you stop.'));
  }
  let calls = callCache.get(meta.id);
  if (calls === undefined && meta.status === 'done') {
    calls = (await loadSession(meta.id)).calls;
    callCache.set(meta.id, calls);
  }
  if (calls !== undefined) body.append(xray(meta, calls), callRows(calls, meta.pageUrl));
  return body;
}

function recordingLine(meta: NetSessionMeta): string {
  const calls = `${meta.counts.calls} call${meta.counts.calls === 1 ? '' : 's'}`;
  if (meta.status === 'recording') return `Recording · ${calls}`;
  if (meta.status === 'stopping') return 'Writing your files…';
  if (meta.error !== null && meta.mdFileName === null) return meta.error;
  const errs = (meta.counts.errors ?? 0) + (meta.counts.failed ?? 0);
  const peels = meta.peels?.length ?? 0;
  const parts = [errs > 0 ? `Bug report · ${errs} problem${errs === 1 ? '' : 's'}` : `API map · ${calls}`];
  if (peels > 0) parts.push(`${peels} component${peels === 1 ? '' : 's'}`);
  parts.push(duration(meta));
  return parts.join(' · ');
}

async function removeRecording(meta: NetSessionMeta): Promise<void> {
  await deleteSession(meta.id);
  const got = await chrome.storage.session.get(NET_INDEX_KEY);
  const ids = (Array.isArray(got[NET_INDEX_KEY]) ? (got[NET_INDEX_KEY] as string[]) : []).filter((x) => x !== meta.id);
  await chrome.storage.session.set({ [NET_INDEX_KEY]: ids });
  await chrome.storage.session.remove(netMetaKey(meta.id));
}

async function recordingEntries(): Promise<FeedEntry[]> {
  const metas = await loadMetas();
  allMetas = metas;
  for (const m of metas) if (m.status === 'done' && callCache.has(m.id) && callCache.get(m.id)?.length !== m.counts.calls) callCache.delete(m.id);
  return metas.map((meta) => ({
    key: `recording:${meta.id}`,
    kind: 'recording' as const,
    site: siteName(meta.pageUrl),
    title: meta.title || host(meta.pageUrl),
    line: recordingLine(meta),
    at: Date.parse(meta.startedAt) || Date.now(),
    state: meta.status === 'recording' ? ('live' as const) : meta.status === 'stopping' ? ('working' as const) : meta.error !== null && meta.mdFileName === null ? ('partial' as const) : ('ready' as const),
    thumb: {},
    sig: `${meta.status}|${meta.counts.calls}|${meta.peels?.length ?? 0}|${meta.mdFileName ?? ''}`,
    copy: async () => ((await loadSettings()).mdLength === 'full' ? buildMd(meta) : shortMd(meta)),
    copyLabel: 'Copy for AI',
    detail: () => recordingDetail(meta),
    remove: () => removeRecording(meta),
  }));
}

export function registerNetSource(): void {
  registerSource({
    kind: 'recording',
    load: recordingEntries,
    watch: (onChange) => {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'session') return;
        if (Object.keys(changes).some((k) => k === NET_INDEX_KEY || k.startsWith('peel:net:'))) onChange();
      });
    },
  });
}
