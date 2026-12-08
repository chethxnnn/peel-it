import { fmtBytes, networkMdFileName, renderNetworkMd } from '../netmode/render';
import { deleteSession, loadSession } from '../netmode/store';
import { NET_INDEX_KEY, netMetaKey, type NetCall, type NetSessionMeta } from '../netmode/types';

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

const banner = $<HTMLElement>('.net-banner');
const bannerMeta = $<HTMLElement>('.net-banner-meta');
const bannerStop = $<HTMLButtonElement>('.net-stop');
const section = $<HTMLElement>('.net-section');
const list = $<HTMLUListElement>('.net-list');
const count = $<HTMLElement>('.net-count');
const startBtn = $<HTMLButtonElement>('.net-start');

const expanded = new Set<string>();
const seen = new Set<string>();
const callCache = new Map<string, NetCall[]>();
const lastStatus = new Map<string, string>();
let first = true;
let recordingTab: number | null = null;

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

async function buildMd(meta: NetSessionMeta): Promise<string> {
  const data = await loadSession(meta.id);
  return renderNetworkMd({ meta, ...data });
}

function duration(meta: NetSessionMeta): string {
  const end = meta.endedAt !== null ? Date.parse(meta.endedAt) : Date.now();
  const s = Math.max(0, Math.round((end - Date.parse(meta.startedAt)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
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

function card(meta: NetSessionMeta, index: number): HTMLLIElement {
  const item = el('li', 'card net-card');
  item.dataset.state = meta.status;
  if (!seen.has(meta.id)) {
    item.classList.add(first ? 'enter-soft' : 'enter');
    item.style.setProperty('--stagger', String(first ? Math.min(index, 6) : 0));
    seen.add(meta.id);
  }
  const open = expanded.has(meta.id);
  const head = el('button', 'card-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(open));
  const thumb = el('span', 'thumb thumb-net');
  thumb.innerHTML = ICON.net;
  if (meta.status === 'recording') thumb.classList.add('is-live');
  const main = el('span', 'card-main');
  main.append(el('span', 'card-title', meta.title || host(meta.pageUrl)));
  const parts = [
    host(meta.pageUrl),
    `${meta.counts.calls} call${meta.counts.calls === 1 ? '' : 's'}`,
    fmtBytes(meta.counts.bytes),
    duration(meta),
  ];
  main.append(el('span', 'card-meta', parts.join(' · ')));
  if (meta.options.filter.trim() !== '') main.append(el('span', 'card-note mono', `filter: ${meta.options.filter}`));
  const side = el('span', 'card-side');
  const chip =
    meta.status === 'recording'
      ? ['Recording', 'chip-live']
      : meta.status === 'stopping'
        ? ['Writing', 'chip-working']
        : meta.error !== null && meta.mdFileName === null
          ? ['Saved', 'chip-partial']
          : ['Ready', 'chip-ready'];
  side.append(el('span', `chip ${chip[1]}`, chip[0]));
  const chev = el('span', 'chev');
  chev.innerHTML = ICON.chevron;
  side.append(chev);
  head.append(thumb, main, side);
  item.append(head);
  if (meta.error !== null) item.append(el('p', 'card-error', meta.error));

  const outer = el('div', 'reveal');
  outer.dataset.open = String(open);
  const inner = el('div', 'reveal-inner');
  outer.append(inner);
  const body = el('div', 'card-body');
  inner.append(body);
  item.append(outer);

  const fill = async (): Promise<void> => {
    body.replaceChildren();
    if (meta.status !== 'recording' && meta.status !== 'stopping') {
      const bar = el('div', 'actions');
      const copy = el('button', 'btn btn-primary btn-wide');
      copy.type = 'button';
      copy.innerHTML = `${ICON.copy}<span>Copy Network MD</span>`;
      copy.addEventListener('click', () => {
        void buildMd(meta)
          .then((md) => navigator.clipboard.writeText(md))
          .then(
            () => flash(copy, true, 'Copied'),
            () => flash(copy, false),
          );
      });
      const dl = el('button', 'btn btn-icon');
      dl.type = 'button';
      dl.title = 'Download the .md';
      dl.setAttribute('aria-label', 'Download the .md');
      dl.innerHTML = ICON.download;
      dl.addEventListener('click', () => {
        void buildMd(meta)
          .then(async (md) => {
            const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
            await chrome.downloads.download({ url, filename: meta.mdFileName ?? networkMdFileName(meta), saveAs: false });
            window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
          })
          .then(
            () => flash(dl, true),
            () => flash(dl, false),
          );
      });
      const del = el('button', 'btn btn-icon');
      del.type = 'button';
      del.title = 'Delete this recording';
      del.setAttribute('aria-label', 'Delete this recording');
      del.innerHTML = ICON.trash;
      del.addEventListener('click', () => {
        void (async () => {
          await deleteSession(meta.id);
          const got = await chrome.storage.session.get(NET_INDEX_KEY);
          const ids = (Array.isArray(got[NET_INDEX_KEY]) ? (got[NET_INDEX_KEY] as string[]) : []).filter((x) => x !== meta.id);
          await chrome.storage.session.set({ [NET_INDEX_KEY]: ids });
          await chrome.storage.session.remove(netMetaKey(meta.id));
        })();
      });
      bar.append(copy, dl, del);
      body.append(bar);
      if (meta.mdFileName !== null) {
        body.append(el('p', 'fine-print', `Saved to Downloads as ${meta.mdFileName}${meta.mdBytes !== null ? ` (${fmtBytes(meta.mdBytes)})` : ''}.`));
      }
    } else {
      body.append(el('p', 'fine-print', 'Recording. Use the page; calls appear here when you stop.'));
    }
    let calls = callCache.get(meta.id);
    if (calls === undefined && meta.status === 'done') {
      calls = (await loadSession(meta.id)).calls;
      callCache.set(meta.id, calls);
    }
    if (calls !== undefined) body.append(callRows(calls, meta.pageUrl));
  };
  if (open) void fill();

  head.addEventListener('click', () => {
    const next = !expanded.has(meta.id);
    if (next) {
      expanded.add(meta.id);
      void fill();
    } else expanded.delete(meta.id);
    outer.classList.add('animating');
    outer.dataset.open = String(next);
    head.setAttribute('aria-expanded', String(next));
    window.setTimeout(() => outer.classList.remove('animating'), 520);
  });
  return item;
}

export async function refreshNet(): Promise<boolean> {
  try {
    return await renderNet();
  } catch (err) {
    console.error('Peel It panel: network list failed to render', err);
    return false;
  }
}

async function renderNet(): Promise<boolean> {
  const metas = await loadMetas();
  const live = metas.find((m) => m.status === 'recording' || m.status === 'stopping') ?? null;
  recordingTab = live?.tabId ?? null;
  banner.hidden = live === null;
  if (live !== null) {
    bannerMeta.textContent =
      live.status === 'stopping'
        ? 'Writing the file…'
        : `${host(live.pageUrl)} · ${live.counts.calls} call${live.counts.calls === 1 ? '' : 's'} · ${fmtBytes(live.counts.bytes)}${live.recent.length > 0 ? ` · ${live.recent[live.recent.length - 1]}` : ''}`;
    bannerStop.disabled = live.status === 'stopping';
  }
  startBtn.disabled = live !== null;
  for (const m of metas) {
    // A recording that just finished opens itself: its file is the result.
    const before = lastStatus.get(m.id);
    if (m.status === 'done' && before !== undefined && before !== 'done') expanded.add(m.id);
    if (!seen.has(m.id) && !first && m.status === 'done') expanded.add(m.id);
    lastStatus.set(m.id, m.status);
    // A finished session that was open while recording reloads its calls.
    if (m.status === 'done' && !callCache.has(m.id) && expanded.has(m.id)) callCache.delete(m.id);
  }
  section.hidden = metas.length === 0;
  count.textContent = `${metas.length} ${metas.length === 1 ? 'recording' : 'recordings'}`;
  list.replaceChildren(...metas.map((m, i) => card(m, i)));
  first = false;
  return metas.length > 0;
}

export function initNetPanel(onChange: () => void): void {
  startBtn.addEventListener('click', () => {
    void chrome.runtime
      .sendMessage({ type: 'peel:net-open' })
      .then((res: unknown) => {
        const r = res as { ok?: boolean; error?: string | null } | undefined;
        if (r && r.ok === false && r.error) {
          startBtn.title = r.error;
          startBtn.classList.add('is-failed');
          window.setTimeout(() => startBtn.classList.remove('is-failed'), 1600);
        }
      })
      .catch(() => undefined);
  });
  bannerStop.addEventListener('click', () => {
    bannerStop.disabled = true;
    bannerStop.textContent = 'Stopping…';
    void chrome.runtime
      .sendMessage({ type: 'peel:net-stop', tabId: recordingTab ?? undefined })
      .catch(() => undefined)
      .finally(() => {
        bannerStop.textContent = 'Stop';
      });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session') return;
    if (Object.keys(changes).some((k) => k === NET_INDEX_KEY || k.startsWith('peel:net:'))) {
      void refreshNet().then(onChange);
    }
  });
  void refreshNet().then(onChange);
}
