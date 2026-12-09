import { animate } from 'motion';
import { ago, filterItems, groupBySite, showChips, tidy, type FeedFilter, type FeedItem, type FeedKind, type FeedPrefs } from './feed-model';

/**
 * The panel feed (v1.1), DOM part. Every result is one 56px row: icon, title,
 * a one-line result, time and Copy. Tapping a row slides in its detail page
 * (with Back), instead of growing an accordion in the list. Sources (captures,
 * recordings, design systems) register here; the feed owns order, tidying,
 * pins, Clear all with undo, and the "ready" toast.
 */

export interface FeedEntry extends FeedItem {
  /** Text for the row's Copy button (the smart default); null hides Copy. */
  copy: (() => Promise<string | null>) | null;
  copyLabel: string;
  detail: () => HTMLElement | Promise<HTMLElement>;
  remove: () => Promise<void>;
}

export interface FeedSource {
  kind: FeedKind;
  load: () => Promise<FeedEntry[]>;
  watch: (onChange: () => void) => void;
}

const PREFS_KEY = 'peel:feed';
const sources: FeedSource[] = [];
const cache = new Map<FeedKind, FeedEntry[]>();
let prefs: FeedPrefs = { pins: [], archived: [] };
let filter: FeedFilter = 'all';
let archiveOpen = false;
let firstPaint = true;
const seen = new Set<string>();
const lastState = new Map<string, string>();
const clearing = new Set<string>();
let openKey: string | null = null;
let openSig = '';

const ICON = {
  capture: '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M3.5 7V4.5a1 1 0 0 1 1-1H7M13 3.5h2.5a1 1 0 0 1 1 1V7M16.5 13v2.5a1 1 0 0 1-1 1H13M7 16.5H4.5a1 1 0 0 1-1-1V13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  recording: '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><circle cx="10" cy="10" r="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="10" cy="10" r="2.6" fill="currentColor"/></svg>',
  design: '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M10 3a7 7 0 1 0 0 14c1 0 1.5-.7 1.5-1.5 0-1.2-1-1.5-1-2.5 0-.8.7-1.5 1.5-1.5H14a3 3 0 0 0 3-3C17 5.6 14 3 10 3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
  copy: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.5 3.5v-.2A1.3 1.3 0 0 0 9.2 2H3.8A1.3 1.3 0 0 0 2.5 3.3v5.4a1.3 1.3 0 0 0 1.3 1.3h.2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  check: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  back: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  pin: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M9.5 2.5 13.5 6.5 11 7.5 8.5 10l.5 3-6.5-6.5 3 .5L8 4.5z M5.5 10.5 2.5 13.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  trash: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chevron: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

const KIND_LABEL: Record<FeedKind, string> = { capture: 'Components', recording: 'Recordings', design: 'Design' };

function $<T extends Element>(sel: string): T {
  const n = document.querySelector<T>(sel);
  if (!n) throw new Error(`Peel It panel: missing ${sel}`);
  return n;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

function motionOn(): boolean {
  const m = document.documentElement.dataset['motion'];
  return m !== 'off' && m !== 'reduced' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function spring(node: Element, kf: Record<string, unknown>, o: { stiffness?: number; damping?: number; delay?: number } = {}): void {
  if (!motionOn()) return;
  animate(node as HTMLElement, kf as never, { type: 'spring', stiffness: o.stiffness ?? 420, damping: o.damping ?? 34, delay: o.delay ?? 0 } as never);
}

export function flashButton(b: HTMLButtonElement, ok: boolean, text?: string): void {
  const before = b.innerHTML;
  b.classList.add(ok ? 'is-done' : 'is-failed');
  b.innerHTML = ok ? `${ICON.check}${text ? `<span>${text}</span>` : ''}` : '<span>Failed</span>';
  b.disabled = true;
  window.setTimeout(() => {
    b.classList.remove('is-done', 'is-failed');
    b.innerHTML = before;
    b.disabled = false;
  }, 1300);
}

// -- prefs -----------------------------------------------------------------------

async function loadPrefs(): Promise<void> {
  try {
    const got = await chrome.storage.local.get(PREFS_KEY);
    const p = got[PREFS_KEY] as Partial<FeedPrefs> | undefined;
    prefs = { pins: Array.isArray(p?.pins) ? p.pins : [], archived: Array.isArray(p?.archived) ? p.archived : [] };
  } catch {
    // keep defaults
  }
}

async function savePrefs(): Promise<void> {
  await chrome.storage.local.set({ [PREFS_KEY]: prefs }).catch(() => undefined);
}

function togglePin(key: string): void {
  prefs.pins = prefs.pins.includes(key) ? prefs.pins.filter((k) => k !== key) : [key, ...prefs.pins];
  void savePrefs();
  paint();
}

// -- toasts ----------------------------------------------------------------------

export function toast(text: string, actions: { label: string; run: () => void }[] = [], ms = 4200): void {
  const host = $<HTMLElement>('.toasts');
  const t = el('div', 'toast');
  t.setAttribute('role', 'status');
  t.append(el('span', 'toast-text', text));
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (motionOn()) {
      animate(t, { opacity: 0, y: 8 } as never, { duration: 0.16 } as never).finished.then(() => t.remove(), () => t.remove());
    } else t.remove();
  };
  for (const a of actions) {
    const b = el('button', 'toast-btn', a.label);
    b.type = 'button';
    b.addEventListener('click', () => {
      a.run();
      close();
    });
    t.append(b);
  }
  host.append(t);
  while (host.children.length > 2) host.firstElementChild?.remove();
  spring(t, { opacity: [0, 1], y: [14, 0], scale: [0.97, 1] }, { stiffness: 480, damping: 32 });
  window.setTimeout(close, ms);
}

// -- rows ------------------------------------------------------------------------

function all(): FeedEntry[] {
  return [...cache.values()].flat().filter((e) => !clearing.has(e.key));
}

function thumbOf(e: FeedEntry): HTMLElement {
  const t = el('span', `row-thumb row-thumb-${e.kind}`);
  if (e.thumb.img) {
    const img = el('img');
    img.src = e.thumb.img;
    img.alt = '';
    t.append(img);
  } else if (e.thumb.swatches && e.thumb.swatches.length > 0) {
    t.classList.add('row-thumb-sw');
    for (const c of e.thumb.swatches.slice(0, 4)) {
      const i = el('i');
      i.style.background = c;
      t.append(i);
    }
  } else t.innerHTML = ICON[e.kind] ?? '';
  if (e.state === 'live') t.classList.add('is-live');
  return t;
}

async function doCopy(e: FeedEntry, b: HTMLButtonElement): Promise<void> {
  try {
    const text = e.copy ? await e.copy() : null;
    if (text === null) throw new Error('nothing');
    await navigator.clipboard.writeText(text);
    flashButton(b, true);
  } catch {
    flashButton(b, false);
  }
}

function row(e: FeedEntry, index: number): HTMLLIElement {
  const li = el('li', 'row');
  li.dataset['state'] = e.state;
  li.dataset['kind'] = e.kind;
  if (!seen.has(e.key)) {
    seen.add(e.key);
    if (!firstPaint) spring(li, { opacity: [0, 1], y: [-8, 0] }, { stiffness: 420, damping: 32 });
    else spring(li, { opacity: [0, 1], y: [6, 0] }, { stiffness: 380, damping: 34, delay: Math.min(index, 8) * 0.025 });
  }
  const main = el('button', 'row-main');
  main.type = 'button';
  main.setAttribute('aria-label', `${e.title}: ${e.line}. Open details`);
  const text = el('span', 'row-text');
  const top = el('span', 'row-top');
  top.append(el('span', 'row-title', e.title));
  if (prefs.pins.includes(e.key)) {
    const p = el('span', 'row-pinned');
    p.innerHTML = ICON.pin;
    p.title = 'Pinned';
    top.append(p);
  }
  text.append(top, el('span', `row-line row-line-${e.state}`, e.line));
  const time = el('span', 'row-time', e.state === 'live' ? 'live' : e.state === 'working' ? '…' : ago(e.at, Date.now()));
  main.append(thumbOf(e), text, time);
  main.addEventListener('click', () => void openDetail(e.key));
  li.append(main);
  if (e.copy && (e.state === 'ready' || e.state === 'partial')) {
    const c = el('button', 'btn btn-icon row-copy');
    c.type = 'button';
    c.innerHTML = ICON.copy;
    c.title = e.copyLabel;
    c.setAttribute('aria-label', e.copyLabel);
    c.addEventListener('click', () => void doCopy(e, c));
    li.append(c);
  }
  return li;
}

function group(label: string, items: FeedEntry[], cls = ''): HTMLElement {
  const g = el('section', `feed-group ${cls}`);
  g.append(el('h3', 'feed-site', label));
  const ul = el('ul', 'rows');
  ul.append(...items.map((e, i) => row(e, i)));
  g.append(ul);
  return g;
}

// -- paint ------------------------------------------------------------------------

function paint(): void {
  const feed = $<HTMLElement>('.feed');
  const list = $<HTMLElement>('.feed-list');
  const empty = $<HTMLElement>('.feed-empty');
  const chips = $<HTMLElement>('.feed-chips');
  const head = $<HTMLElement>('.feed-head');
  const entries = all();
  const byKey = new Map(entries.map((e) => [e.key, e]));

  // Chips only for long feeds; a filter with nothing left falls back to All.
  const counts: Record<string, number> = { all: entries.length, capture: 0, recording: 0, design: 0 };
  for (const e of entries) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
  if (filter !== 'all' && (counts[filter] ?? 0) === 0) filter = 'all';
  chips.hidden = !showChips(entries.length);
  if (!chips.hidden) {
    chips.replaceChildren(
      ...(['all', 'capture', 'recording', 'design'] as FeedFilter[])
        .filter((f) => f === 'all' || (counts[f] ?? 0) > 0)
        .map((f) => {
          const b = el('button', 'chip-btn');
          b.type = 'button';
          b.setAttribute('aria-pressed', String(filter === f));
          b.append(el('span', '', f === 'all' ? 'All' : KIND_LABEL[f]), el('span', 'chip-n', String(counts[f] ?? 0)));
          b.addEventListener('click', () => {
            filter = f;
            paint();
          });
          return b;
        }),
    );
  }

  const shown = filterItems(entries, filter) as FeedEntry[];
  const t = tidy(shown, prefs, Date.now());
  const nodes: HTMLElement[] = [];
  if (t.pinned.length > 0) nodes.push(group('Pinned', t.pinned.map((i) => byKey.get(i.key) as FeedEntry), 'feed-pins'));
  for (const g of groupBySite(t.recent)) nodes.push(group(g.site, g.items.map((i) => byKey.get(i.key) as FeedEntry)));
  if (t.archive.length > 0) {
    const a = el('section', 'feed-archive');
    const toggle = el('button', 'archive-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(archiveOpen));
    toggle.innerHTML = `${ICON.chevron}<span>Archive</span>`;
    toggle.append(el('span', 'chip-n', String(t.archive.length)));
    toggle.addEventListener('click', () => {
      archiveOpen = !archiveOpen;
      paint();
    });
    a.append(toggle);
    if (archiveOpen) {
      const ul = el('ul', 'rows');
      ul.append(...t.archive.map((i, n) => row(byKey.get(i.key) as FeedEntry, n)));
      a.append(ul);
    }
    nodes.push(a);
  }
  list.replaceChildren(...nodes);
  const any = entries.length > 0;
  empty.hidden = any;
  head.hidden = !any;
  feed.classList.toggle('is-empty', !any);
  $<HTMLElement>('.feed-count').textContent = any ? String(entries.length) : '';
  firstPaint = false;

  // Results that just finished: a toast with Copy, no auto-open.
  for (const e of entries) {
    const before = lastState.get(e.key);
    const done = e.state === 'ready' || e.state === 'partial';
    if (done && before !== undefined && before !== e.state && (before === 'working' || before === 'live')) {
      const actions = [{ label: 'Open', run: () => void openDetail(e.key) }];
      if (e.copy) actions.unshift({ label: 'Copy', run: () => void e.copy?.().then((x) => (x ? navigator.clipboard.writeText(x) : undefined)) });
      toast(`${e.title} is ready`, actions, 6000);
    }
    lastState.set(e.key, e.state);
  }
  // A brand-new result that arrived already finished counts too.
  // (Handled by lastState: first sight records it silently.)

  // Keep an open detail page in step with its item.
  if (openKey !== null) {
    const cur = byKey.get(openKey);
    if (!cur) closeDetail();
    else if (cur.sig !== openSig) void fillDetail(cur, false);
  }
}

// -- detail page ---------------------------------------------------------------------

async function fillDetail(e: FeedEntry, animateIn: boolean): Promise<void> {
  const page = $<HTMLElement>('.page');
  openKey = e.key;
  openSig = e.sig;
  const head = el('header', 'page-head');
  const back = el('button', 'btn btn-icon page-back');
  back.type = 'button';
  back.innerHTML = ICON.back;
  back.title = 'Back (Esc)';
  back.setAttribute('aria-label', 'Back');
  back.addEventListener('click', closeDetail);
  const titles = el('div', 'page-titles');
  titles.append(el('h2', 'page-title', e.title), el('p', 'page-sub', `${e.site} · ${e.state === 'live' ? 'recording now' : ago(e.at, Date.now())}`));
  const pin = el('button', 'btn btn-icon page-pin');
  pin.type = 'button';
  pin.innerHTML = ICON.pin;
  pin.title = prefs.pins.includes(e.key) ? 'Unpin' : 'Pin to the top';
  pin.setAttribute('aria-pressed', String(prefs.pins.includes(e.key)));
  pin.addEventListener('click', () => {
    togglePin(e.key);
    pin.setAttribute('aria-pressed', String(prefs.pins.includes(e.key)));
    pin.title = prefs.pins.includes(e.key) ? 'Unpin' : 'Pin to the top';
  });
  const del = el('button', 'btn btn-icon page-del');
  del.type = 'button';
  del.innerHTML = ICON.trash;
  del.title = 'Remove';
  del.setAttribute('aria-label', 'Remove');
  del.addEventListener('click', () => {
    closeDetail();
    removeWithUndo([e]);
  });
  head.append(back, titles, pin, del);
  const body = el('div', 'page-body');
  page.replaceChildren(head, body);
  page.hidden = false;
  document.body.classList.add('page-open');
  try {
    body.append(await e.detail());
  } catch (err) {
    body.append(el('p', 'fine-print', `Could not open this item: ${String(err)}`));
  }
  if (animateIn) {
    spring(page, { x: ['100%', '0%'] }, { stiffness: 340, damping: 36 });
    spring($<HTMLElement>('.panel'), { x: [0, -24], opacity: [1, 0.6] }, { stiffness: 340, damping: 36 });
    back.focus({ preventScroll: true });
  }
}

export async function openDetail(key: string): Promise<void> {
  const e = all().find((x) => x.key === key);
  if (!e) return;
  await fillDetail(e, openKey === null);
}

export function closeDetail(): void {
  const page = $<HTMLElement>('.page');
  if (page.hidden) return;
  openKey = null;
  document.body.classList.remove('page-open');
  const panel = $<HTMLElement>('.panel');
  if (motionOn()) {
    animate(panel, { x: 0, opacity: 1 } as never, { type: 'spring', stiffness: 380, damping: 36 } as never);
    animate(page, { x: '100%' } as never, { type: 'spring', stiffness: 380, damping: 40 } as never).finished.then(
      () => {
        if (openKey === null) page.hidden = true;
      },
      () => undefined,
    );
  } else {
    panel.style.transform = '';
    panel.style.opacity = '';
    page.hidden = true;
  }
}

// -- remove / clear with undo ----------------------------------------------------------

function removeWithUndo(items: FeedEntry[]): void {
  for (const i of items) clearing.add(i.key);
  paint();
  let undone = false;
  toast(
    items.length === 1 ? `Removed ${items[0]?.title ?? 'item'}` : `Cleared ${items.length} items`,
    [
      {
        label: 'Undo',
        run: () => {
          undone = true;
          for (const i of items) clearing.delete(i.key);
          paint();
        },
      },
    ],
    6000,
  );
  window.setTimeout(() => {
    if (undone) return;
    void Promise.all(items.map((i) => i.remove().catch(() => undefined))).then(() => {
      for (const i of items) clearing.delete(i.key);
      prefs.pins = prefs.pins.filter((k) => !items.some((i) => i.key === k));
      prefs.archived = prefs.archived.filter((k) => !items.some((i) => i.key === k));
      void savePrefs();
    });
  }, 6200);
}

// -- boot ------------------------------------------------------------------------------------

async function reload(kind?: FeedKind): Promise<void> {
  const list = kind ? sources.filter((s) => s.kind === kind) : sources;
  await Promise.all(
    list.map(async (s) => {
      try {
        cache.set(s.kind, await s.load());
      } catch (err) {
        console.error(`Peel It panel: ${s.kind} feed failed`, err);
      }
    }),
  );
  paint();
}

export function registerSource(s: FeedSource): void {
  sources.push(s);
  s.watch(() => void reload(s.kind));
}

export async function initFeed(): Promise<void> {
  await loadPrefs();
  $<HTMLButtonElement>('.feed-clear').addEventListener('click', () => {
    const items = all().filter((e) => !prefs.pins.includes(e.key) && e.state !== 'live' && e.state !== 'working');
    if (items.length > 0) removeWithUndo(items);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openKey !== null) {
      const pal = document.querySelector<HTMLElement>('.palette');
      if (pal && !pal.hidden) return;
      e.preventDefault();
      closeDetail();
    }
  });
  // Relative times stay fresh.
  window.setInterval(paint, 60_000);
  await reload();
}

// -- the one "Copy for AI" bar every detail page shares ------------------------

export interface CopyBarOptions {
  short: () => Promise<string>;
  /** null when a result has only one length. */
  full: (() => Promise<string>) | null;
  /** File name (without folder) and site folder for Download / Send to agent. */
  fileName: (length: 'short' | 'full') => string;
  site: string;
  defaultLength: 'short' | 'full';
  /** What "short" and "full" mean for this result, shown under the button. */
  hint?: { short: string; full: string };
}

const SEND_PROMPT = 'I just sent you a Peel It capture. Read it with the peel-it MCP tool latest_capture, then help me with it.';

export function copyBar(o: CopyBarOptions): HTMLElement {
  const wrap = el('div', 'copybar');
  let length: 'short' | 'full' = o.full ? o.defaultLength : 'short';
  const get = (): Promise<string> => (length === 'full' && o.full ? o.full() : o.short());
  const main = el('div', 'copybar-main');
  const copy = el('button', 'btn btn-primary btn-wide copybar-copy');
  copy.type = 'button';
  copy.innerHTML = `${ICON.copy}<span>Copy for AI</span>`;
  copy.addEventListener('click', () => {
    void get()
      .then((t) => navigator.clipboard.writeText(t))
      .then(
        () => flashButton(copy, true, 'Copied'),
        () => flashButton(copy, false),
      );
  });
  main.append(copy);
  const hint = el('p', 'copybar-hint');
  const size = async (): Promise<void> => {
    try {
      const t = await get();
      const kb = t.length / 1024;
      const what = o.hint ? (length === 'full' ? o.hint.full : o.hint.short) : length === 'full' ? 'everything' : 'the essentials';
      hint.textContent = `${length === 'full' ? 'Full' : 'Short'}: ${what} · ${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
    } catch {
      hint.textContent = '';
    }
  };
  if (o.full) {
    const seg = el('div', 'copybar-len');
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', 'Length');
    for (const v of ['short', 'full'] as const) {
      const b = el('button', 'copybar-seg', v === 'short' ? 'Short' : 'Full');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(length === v));
      b.addEventListener('click', () => {
        length = v;
        for (const x of seg.querySelectorAll('button')) x.setAttribute('aria-checked', String(x === b));
        void size();
      });
      seg.append(b);
    }
    main.append(seg);
  }
  const side = el('div', 'copybar-side');
  const send = el('button', 'btn btn-quiet copybar-send');
  send.type = 'button';
  send.title = 'Save it to your Peel It folder and copy a one-line prompt for an agent with the Peel It MCP server';
  send.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2.5 7.6 13.5 2.5 9.4 13.5 7.7 8.3z M7.7 8.3l5.8-5.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/></svg><span>Send to agent</span>';
  send.addEventListener('click', () => {
    void (async () => {
      const text = await get();
      const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
      try {
        const { deliver } = await import('../shared/output');
        await deliver(url, o.fileName(length), { explicit: true, site: o.site });
        await navigator.clipboard.writeText(SEND_PROMPT).catch(() => undefined);
        flashButton(send, true, 'Sent');
        toast('Saved for your agent. A prompt to read it is on your clipboard.', [
          { label: 'Set up MCP', run: () => void chrome.tabs.create({ url: `${chrome.runtime.getURL('src/options/index.html')}#agents` }) },
        ], 6000);
      } catch {
        flashButton(send, false);
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    })();
  });
  const dl = el('button', 'btn btn-quiet copybar-dl');
  dl.type = 'button';
  dl.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 2.5v8M4.8 7.6 8 10.8l3.2-3.2M3 13.5h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Download</span>';
  dl.addEventListener('click', () => {
    void (async () => {
      const text = await get();
      const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
      try {
        const { deliver } = await import('../shared/output');
        await deliver(url, o.fileName(length), { explicit: true, site: o.site });
        flashButton(dl, true);
      } catch {
        flashButton(dl, false);
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    })();
  });
  side.append(send, dl);
  wrap.append(main, hint, side);
  void size();
  return wrap;
}

/** Secondary files live behind one disclosure, so the page leads with Copy for AI. */
export function moreFiles(content: HTMLElement, label = 'More files'): HTMLElement {
  const d = el('details', 'more-files');
  const s = el('summary', '');
  s.innerHTML = `${ICON.chevron}<span></span>`;
  (s.querySelector('span') as HTMLElement).textContent = label;
  d.append(s, content);
  return d;
}
