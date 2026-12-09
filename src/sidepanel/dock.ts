import 'number-flow';
import { animate } from 'motion';
import { MODES, MODE_ORDER } from '../ui/modes';
import { bindAppearance, onSettingsChanged, saveSettings, type ModeId, type Settings } from '../shared/settings';
import { NET_INDEX_KEY, netMetaKey, sessionMode, type NetSessionMeta } from '../netmode/types';

/**
 * Side panel v1.0 shell: header, the mode dock with its sliding pill, the
 * mstage card for the chosen mode, the live recording card (rolling
 * counters, Mark bug, Stop), and the Ctrl K command palette.
 */

const $ = <T extends Element>(sel: string): T => {
  const n = document.querySelector<T>(sel);
  if (!n) throw new Error(`Peel It panel: missing ${sel}`);
  return n;
};

const dock = $<HTMLElement>('.dock');
const pill = $<HTMLElement>('.dock-pill');
const moreMenu = $<HTMLElement>('.more-menu');
/** Modes shown as strip segments; the rest sit under More. */
const STRIP_MAX = 4;
let explain = false;
const mstage = $<HTMLElement>('.mstage');
const live = $<HTMLElement>('.live');
const palette = $<HTMLElement>('.palette');
const paletteInput = $<HTMLInputElement>('.palette-input');
const paletteList = $<HTMLUListElement>('.palette-list');

let settings: Settings;
let current: ModeId = 'peel';
let liveMeta: NetSessionMeta | null = null;

function motionOn(): boolean {
  const m = document.documentElement.dataset['motion'];
  return m !== 'off' && m !== 'reduced' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function spring(el: Element, kf: Record<string, unknown>, o: { stiffness?: number; damping?: number; delay?: number } = {}): void {
  if (!motionOn()) return;
  animate(el as HTMLElement, kf as never, { type: 'spring', stiffness: o.stiffness ?? 420, damping: o.damping ?? 34, delay: o.delay ?? 0 } as never);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

// -- starting a mode -----------------------------------------------------------

async function start(mode: ModeId): Promise<string | null> {
  const send = async (msg: object): Promise<string | null> => {
    try {
      const r = (await chrome.runtime.sendMessage(msg)) as { ok?: boolean; error?: string | null } | undefined;
      return r && r.ok === false ? (r.error ?? 'Could not start.') : null;
    } catch {
      return 'The extension did not answer.';
    }
  };
  if (mode === 'peel' || mode === 'learn') {
    const m = mode === 'peel' && explain ? 'learn' : mode;
    void chrome.runtime.sendMessage({ type: 'peel:panel-start', mode: m }).catch(() => undefined);
    return null;
  }
  if (mode === 'design') return send({ type: 'peel:design-open' });
  // Record is the one front door for recording: network + errors + UI, linked.
  return send({ type: 'peel:session-open', mode: mode === 'record' ? 'combined' : mode });
}

// -- dock ------------------------------------------------------------------------

function placePill(btn: HTMLElement, anim: boolean): void {
  const x = btn.offsetLeft;
  const w = btn.offsetWidth;
  if (anim && motionOn()) animate(pill, { x, width: w } as never, { type: 'spring', stiffness: 520, damping: 38 } as never);
  else {
    pill.style.transform = `translateX(${x}px)`;
    pill.style.width = `${w}px`;
  }
}

/**
 * Keep the chosen mode near the middle of the dock, so the modes on
 * either side are always visible: pick the last visible mode and the
 * dock glides left to show the next one. A spring drives scrollLeft,
 * so it eases in and settles like the pill does.
 */
let scrollAnim: { stop(): void } | null = null;
function revealNeighbours(btn: HTMLElement, anim: boolean): void {
  const max = dock.scrollWidth - dock.clientWidth;
  if (max <= 0) return;
  const target = Math.max(0, Math.min(max, btn.offsetLeft - (dock.clientWidth - btn.offsetWidth) / 2));
  scrollAnim?.stop();
  if (!anim || !motionOn()) {
    dock.scrollLeft = target;
    updateEdges();
    return;
  }
  scrollAnim = animate(dock.scrollLeft, target, {
    type: 'spring',
    stiffness: 260,
    damping: 32,
    onUpdate: (v: number) => {
      dock.scrollLeft = v;
    },
  } as never) as unknown as { stop(): void };
}

/** Soft fades on the dock's edges show there are more modes that way. */
function updateEdges(): void {
  const max = dock.scrollWidth - dock.clientWidth;
  dock.classList.toggle('fade-left', dock.scrollLeft > 2);
  dock.classList.toggle('fade-right', max > 2 && dock.scrollLeft < max - 2);
}

function stripModes(): ModeId[] {
  const modes = settings.modes.length > 0 ? settings.modes : (['peel', 'record', 'design'] as ModeId[]);
  return modes.slice(0, STRIP_MAX);
}

function moreModes(): ModeId[] {
  const strip = stripModes();
  return MODE_ORDER.filter((m) => !strip.includes(m));
}

function renderDock(): void {
  const strip = stripModes();
  if (!strip.includes(current) && !moreModes().includes(current)) current = strip[0] as ModeId;
  for (const b of [...dock.querySelectorAll('button')]) b.remove();
  for (const id of strip) {
    const m = MODES[id];
    const b = el('button', 'dock-btn');
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(id === current));
    b.dataset['mode'] = id;
    b.title = `${m.title}: ${m.tagline}`;
    b.innerHTML = `${m.icon}<span>${m.title}</span>`;
    b.addEventListener('click', () => select(id, true));
    dock.append(b);
  }
  if (moreModes().length > 0) {
    const more = el('button', 'dock-btn dock-more');
    more.type = 'button';
    more.dataset['mode'] = 'more';
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    more.addEventListener('click', () => toggleMore());
    dock.append(more);
  }
  paintMore();
  requestAnimationFrame(() => {
    const active = activeButton();
    if (active) placePill(active, false);
    updateEdges();
  });
}

/** The More segment names the mode picked from it, so the strip never lies. */
function paintMore(): void {
  const more = dock.querySelector<HTMLElement>('.dock-more');
  if (!more) return;
  const inMore = moreModes().includes(current);
  more.setAttribute('aria-selected', String(inMore));
  const chev = '<svg class="more-chev" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  more.innerHTML = inMore ? `${MODES[current].icon}<span>${MODES[current].title}</span>${chev}` : `<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="5" cy="10" r="1.4" fill="currentColor"/><circle cx="10" cy="10" r="1.4" fill="currentColor"/><circle cx="15" cy="10" r="1.4" fill="currentColor"/></svg><span>More</span>`;
  more.title = 'More modes';
}

function activeButton(): HTMLElement | null {
  return dock.querySelector<HTMLElement>(`[data-mode="${current}"]`) ?? (moreModes().includes(current) ? dock.querySelector<HTMLElement>('.dock-more') : null);
}

function toggleMore(force?: boolean): void {
  const open = force ?? moreMenu.hidden;
  const btn = dock.querySelector<HTMLElement>('.dock-more');
  btn?.setAttribute('aria-expanded', String(open));
  if (!open) {
    moreMenu.hidden = true;
    return;
  }
  moreMenu.replaceChildren(
    ...moreModes().map((id) => {
      const m = MODES[id];
      const b = el('button', 'more-item');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.innerHTML = `${m.icon}<span class="more-text"><b></b><span></span></span>`;
      (b.querySelector('b') as HTMLElement).textContent = m.title;
      (b.querySelector('.more-text span') as HTMLElement).textContent = m.tagline;
      b.addEventListener('click', () => {
        toggleMore(false);
        select(id, true);
      });
      return b;
    }),
  );
  const pin = el('button', 'more-item more-settings');
  pin.type = 'button';
  pin.textContent = 'Pin modes to the strip…';
  pin.addEventListener('click', () => {
    toggleMore(false);
    void chrome.tabs.create({ url: `${chrome.runtime.getURL('src/options/index.html')}#modes` });
  });
  moreMenu.append(pin);
  moreMenu.hidden = false;
  if (btn) {
    const r = btn.getBoundingClientRect();
    moreMenu.style.top = `${r.bottom + 6}px`;
    moreMenu.style.right = `${Math.max(8, innerWidth - r.right)}px`;
  }
  spring(moreMenu, { opacity: [0, 1], y: [-6, 0], scale: [0.97, 1] }, { stiffness: 520, damping: 34 });
  (moreMenu.querySelector('button') as HTMLButtonElement | null)?.focus();
}

function select(id: ModeId, anim: boolean): void {
  const prev = current;
  current = id;
  for (const b of dock.querySelectorAll<HTMLElement>('.dock-btn:not(.dock-more)')) b.setAttribute('aria-selected', String(b.dataset['mode'] === id));
  paintMore();
  const active = activeButton();
  if (active) {
    placePill(active, anim);
    revealNeighbours(active, anim);
  }
  const order = MODE_ORDER;
  renderMstage(anim ? (order.indexOf(id) >= order.indexOf(prev) ? 1 : -1) : 0);
  try {
    sessionStorage.setItem('peel:mode', id);
  } catch {
    // ignore
  }
}

// -- mstage ------------------------------------------------------------------------

function renderMstage(dir: number): void {
  const m = MODES[current];
  const card = el('div', `mstage-card mstage-${m.id}`);
  const icon = el('span', 'mstage-ico');
  icon.innerHTML = m.icon;
  const head = el('div', 'mstage-head');
  const titles = el('div', 'mstage-titles');
  titles.append(el('h2', '', m.title), el('p', '', m.tagline));
  head.append(icon, titles);
  const detail = el('p', 'mstage-detail', m.detail);
  const foot = el('div', 'mstage-foot');
  const go = el('button', 'btn btn-primary mstage-go');
  go.type = 'button';
  const busy = liveMeta !== null && current !== 'peel' && current !== 'learn' && current !== 'design';
  go.innerHTML = `<span>${busy ? 'Recording…' : m.id === 'design' ? 'Scan this page' : m.id === 'peel' || m.id === 'learn' ? 'Pick an element' : m.id === 'record' ? 'Start recording' : 'Start'}</span>`;
  go.disabled = busy;
  if (m.key) go.append(Object.assign(el('kbd', 'kbd kbd-on'), { textContent: m.key }));
  const makes = el('span', 'mstage-makes', m.makes);
  const err = el('p', 'mstage-err');
  err.hidden = true;
  go.addEventListener('click', () => {
    spring(go, { scale: [0.95, 1] }, { stiffness: 600, damping: 20 });
    void start(m.id).then((e) => {
      err.hidden = e === null;
      if (e !== null) {
        err.textContent = e;
        spring(err, { opacity: [0, 1], y: [-4, 0] });
      }
    });
  });
  foot.append(go, makes);
  card.append(head, detail, foot, err);
  if (m.id === 'peel') {
    // Learn lives here now: the same peel, written as a lesson.
    const sw = el('label', 'explain');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = explain;
    box.addEventListener('change', () => {
      explain = box.checked;
      try {
        sessionStorage.setItem('peel:explain', explain ? '1' : '');
      } catch {
        // ignore
      }
      makes.textContent = explain ? 'Lesson MD' : m.makes;
    });
    sw.append(box, el('span', 'explain-track'), el('span', 'explain-text', 'Explain it to me'));
    sw.title = 'Write a lesson about how it was built, instead of a rebuild spec';
    foot.append(sw);
    if (explain) makes.textContent = 'Lesson MD';
  }
  mstage.replaceChildren(card);
  if (dir !== 0) spring(card, { opacity: [0, 1], x: [dir * 22, 0] }, { stiffness: 460, damping: 36 });
}

// -- live card --------------------------------------------------------------------

type Flow = HTMLElement & { update(v: number): void; format?: Intl.NumberFormatOptions };
const flows = new Map<string, Flow>();

function flow(key: string): Flow {
  let f = flows.get(key);
  if (!f) {
    f = document.createElement('number-flow') as Flow;
    // Big numbers stay short so a tile never overflows: 12,881 -> 12.9K.
    f.format = { notation: 'compact', maximumFractionDigits: 1 };
    live.querySelector(`[data-k="${key}"]`)?.append(f);
    flows.set(key, f);
  }
  return f;
}

function host(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

const TITLES: Record<string, string> = { network: 'Network', debug: 'Debug', combined: 'Recording', raw: 'Raw' };

async function refreshLive(): Promise<void> {
  const got = await chrome.storage.session.get(NET_INDEX_KEY);
  const ids = Array.isArray(got[NET_INDEX_KEY]) ? (got[NET_INDEX_KEY] as string[]) : [];
  const metas = ids.length ? await chrome.storage.session.get(ids.map(netMetaKey)) : {};
  const m =
    ids
      .map((id) => metas[netMetaKey(id)] as NetSessionMeta | undefined)
      .filter((x): x is NetSessionMeta => x !== undefined)
      .find((x) => x.status === 'recording' || x.status === 'stopping') ?? null;
  const was = liveMeta;
  liveMeta = m;
  const show = m !== null;
  if (show && live.hidden) {
    live.hidden = false;
    spring(live, { opacity: [0, 1], y: [-10, 0], scale: [0.98, 1] }, { stiffness: 380, damping: 30 });
  } else if (!show && !live.hidden) {
    live.hidden = true;
  }
  // While recording, the stage steps aside and the strip shows the mode that
  // is actually running (locked), so the tab and the live bar always agree.
  mstage.hidden = show;
  dock.classList.toggle('is-locked', show);
  if (m) {
    const sm = sessionMode(m.options);
    const running: ModeId = sm === 'combined' ? 'record' : (sm as ModeId);
    if (current !== running) select(running, true);
  }
  if ((was === null) !== (m === null)) renderMstage(0);
  if (!m) return;
  const mode = sessionMode(m.options);
  live.dataset['mode'] = mode;
  ($<HTMLElement>('.live-title')).textContent = m.status === 'stopping' ? 'Writing your files…' : (TITLES[mode] ?? 'Recording');
  ($<HTMLElement>('.live-host')).textContent = host(m.pageUrl);
  flow('calls').update(m.counts.calls);
  flow('errors').update((m.counts.errors ?? 0) + (m.counts.failed ?? 0));
  // Size picks its own unit: KB up to 1 MB, then MB, then GB.
  const kb = m.counts.bytes / 1024;
  const unit = kb >= 1024 * 1024 ? 'GB' : kb >= 1024 ? 'MB' : 'KB';
  const size = unit === 'GB' ? kb / 1024 / 1024 : unit === 'MB' ? kb / 1024 : kb;
  flow('kb').update(unit === 'KB' ? Math.round(size) : Math.round(size * 10) / 10);
  const unitEl = live.querySelector<HTMLElement>('[data-k="kb"] + .stat-l');
  if (unitEl && unitEl.textContent !== unit) unitEl.textContent = unit;
  live.classList.toggle('has-errors', (m.counts.errors ?? 0) + (m.counts.failed ?? 0) > 0);
  const ticker = $<HTMLElement>('.live-ticker');
  const last = m.recent[m.recent.length - 1] ?? '';
  if (ticker.textContent !== last) {
    ticker.textContent = last;
    spring(ticker, { opacity: [0, 1], y: [6, 0] }, { stiffness: 500, damping: 40 });
  }
  const stop = $<HTMLButtonElement>('.live-stop');
  stop.disabled = m.status === 'stopping';
  (stop.querySelector('span') as HTMLElement).textContent = m.status === 'stopping' ? 'Writing…' : 'Stop';
  ($<HTMLButtonElement>('.live-peel')).hidden = mode !== 'combined' && mode !== 'network';
  ($<HTMLButtonElement>('.live-mark')).hidden = mode === 'network';
}

function bindLive(): void {
  $<HTMLButtonElement>('.live-stop').addEventListener('click', (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true;
    void chrome.runtime.sendMessage({ type: 'peel:net-stop', tabId: liveMeta?.tabId }).catch(() => undefined);
  });
  $<HTMLButtonElement>('.live-mark').addEventListener('click', (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    void chrome.runtime.sendMessage({ type: 'peel:net-mark', tabId: liveMeta?.tabId, note: '' }).then(() => {
      const label = b.querySelector('span') as HTMLElement;
      b.classList.add('is-done');
      label.textContent = 'Marked';
      spring(b, { scale: [0.92, 1] }, { stiffness: 600, damping: 16 });
      window.setTimeout(() => {
        b.classList.remove('is-done');
        label.textContent = 'Mark bug';
      }, 1200);
    });
  });
  $<HTMLButtonElement>('.live-peel').addEventListener('click', () => {
    void chrome.runtime.sendMessage({ type: 'peel:panel-start', mode: 'combined' }).catch(() => undefined);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && Object.keys(changes).some((k) => k === NET_INDEX_KEY || k.startsWith('peel:net:'))) void refreshLive();
  });
}

// -- command palette ---------------------------------------------------------------

interface Command {
  label: string;
  hint: string;
  run: () => void;
}

function commands(): Command[] {
  const list: Command[] = MODE_ORDER.map((id) => ({
    label: `${MODES[id].title}: ${MODES[id].id === 'design' ? 'scan this page' : 'start'}`,
    hint: MODES[id].key || MODES[id].tagline,
    run: () => {
      select(id, true);
      void start(id);
    },
  }));
  if (liveMeta) {
    list.unshift({ label: 'Stop recording and write files', hint: 'Live', run: () => void chrome.runtime.sendMessage({ type: 'peel:net-stop', tabId: liveMeta?.tabId }) });
    list.unshift({ label: 'Mark bug now', hint: 'Live', run: () => void chrome.runtime.sendMessage({ type: 'peel:net-mark', tabId: liveMeta?.tabId, note: '' }) });
  }
  list.push(
    { label: 'Open Settings', hint: 'Ctrl ,', run: () => void chrome.runtime.openOptionsPage() },
    { label: 'Theme: light', hint: 'Appearance', run: () => void saveSettings({ theme: 'light' }) },
    { label: 'Theme: dark', hint: 'Appearance', run: () => void saveSettings({ theme: 'dark' }) },
    { label: 'Theme: midnight', hint: 'Appearance', run: () => void saveSettings({ theme: 'midnight' }) },
    { label: 'Theme: follow system', hint: 'Appearance', run: () => void saveSettings({ theme: 'system' }) },
    { label: 'Files: download automatically', hint: 'Delivery', run: () => void saveSettings({ delivery: 'auto' }) },
    { label: 'Files: keep in panel', hint: 'Delivery', run: () => void saveSettings({ delivery: 'panel' }) },
    { label: 'Install Peel It into a project for my agent', hint: 'AI agents', run: () => void chrome.tabs.create({ url: `${chrome.runtime.getURL('src/options/index.html')}#agents` }) },
    { label: 'Run setup again', hint: 'Onboarding', run: () => void chrome.tabs.create({ url: chrome.runtime.getURL('src/onboarding/index.html') }) },
  );
  return list;
}

let paletteIndex = 0;
let paletteItems: Command[] = [];

function score(label: string, q: string): number {
  if (!q) return 1;
  const l = label.toLowerCase();
  if (l.includes(q)) return 2 + (l.startsWith(q) ? 1 : 0);
  let i = 0;
  for (const ch of l) if (ch === q[i]) i += 1;
  return i === q.length ? 1 : 0;
}

function renderPalette(): void {
  const q = paletteInput.value.trim().toLowerCase();
  paletteItems = commands()
    .map((c) => ({ c, s: score(c.label, q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.c);
  paletteIndex = Math.min(paletteIndex, Math.max(0, paletteItems.length - 1));
  paletteList.replaceChildren(
    ...paletteItems.map((c, i) => {
      const li = el('li', 'palette-item');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === paletteIndex));
      li.append(el('span', '', c.label), el('span', 'palette-hint', c.hint));
      li.addEventListener('mousemove', () => {
        if (paletteIndex !== i) {
          paletteIndex = i;
          renderPalette();
        }
      });
      li.addEventListener('click', () => runPalette(i));
      return li;
    }),
  );
  if (paletteItems.length === 0) paletteList.append(el('li', 'palette-empty', 'No command matches.'));
}

function openPalette(): void {
  palette.hidden = false;
  paletteInput.value = '';
  paletteIndex = 0;
  renderPalette();
  paletteInput.focus();
  spring(palette.firstElementChild as Element, { opacity: [0, 1], scale: [0.96, 1], y: [-8, 0] }, { stiffness: 520, damping: 34 });
}

function closePalette(): void {
  palette.hidden = true;
}

function runPalette(i: number): void {
  const c = paletteItems[i];
  closePalette();
  c?.run();
}

function bindPalette(): void {
  $<HTMLButtonElement>('.open-palette').addEventListener('click', openPalette);
  palette.addEventListener('click', (e) => {
    if (e.target === palette) closePalette();
  });
  paletteInput.addEventListener('input', () => {
    paletteIndex = 0;
    renderPalette();
  });
  paletteInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      paletteIndex = Math.min(paletteItems.length - 1, paletteIndex + 1);
      renderPalette();
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      paletteIndex = Math.max(0, paletteIndex - 1);
      renderPalette();
      e.preventDefault();
    } else if (e.key === 'Enter') runPalette(paletteIndex);
    else if (e.key === 'Escape') closePalette();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (palette.hidden) openPalette();
      else closePalette();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === ',') {
      e.preventDefault();
      void chrome.runtime.openOptionsPage();
    }
    if (palette.hidden && !dock.classList.contains('is-locked') && !e.ctrlKey && !e.metaKey && !e.altKey && /^[1-4]$/.test(e.key) && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
      const id = stripModes()[Number(e.key) - 1];
      if (id) select(id, true);
    }
    if (e.key === 'Escape' && !moreMenu.hidden) toggleMore(false);
  });
}

// -- boot -------------------------------------------------------------------------------

export async function initDock(): Promise<void> {
  settings = await bindAppearance();
  ($<HTMLImageElement>('.logo')).src = chrome.runtime.getURL('public/icons/icon-48.png');
  $<HTMLButtonElement>('.open-settings').addEventListener('click', () => void chrome.runtime.openOptionsPage());
  try {
    const saved = sessionStorage.getItem('peel:mode') as ModeId | null;
    if (saved && (MODE_ORDER as string[]).includes(saved)) current = saved;
    explain = sessionStorage.getItem('peel:explain') === '1';
  } catch {
    // ignore
  }
  if (current === 'learn') {
    current = 'peel';
    explain = true;
  }
  renderDock();
  renderMstage(0);
  bindLive();
  document.addEventListener('pointerdown', (e) => {
    if (moreMenu.hidden) return;
    const t = e.target as Node;
    if (!moreMenu.contains(t) && !dock.querySelector('.dock-more')?.contains(t)) toggleMore(false);
  });
  bindPalette();
  new ResizeObserver(() => {
    const active = activeButton();
    if (active) placePill(active, false);
    updateEdges();
  }).observe(dock);
  dock.addEventListener('scroll', updateEdges, { passive: true });
  // A mouse wheel scrolls the dock sideways.
  dock.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      scrollAnim?.stop();
      dock.scrollLeft += e.deltaY;
    },
    { passive: false },
  );
  // Arrow keys move between modes while the dock has focus.
  dock.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = stripModes().indexOf(current) + (e.key === 'ArrowRight' ? 1 : -1);
    const id = stripModes()[i];
    if (id) {
      e.preventDefault();
      select(id, true);
      dock.querySelector<HTMLElement>(`[data-mode="${id}"]`)?.focus();
    }
  });
  onSettingsChanged((s) => {
    const modesChanged = s.modes.join() !== settings.modes.join();
    settings = s;
    if (modesChanged) {
      renderDock();
      renderMstage(0);
    }
  });
  await refreshLive();
  const top = $<HTMLElement>('.top');
  window.addEventListener('scroll', () => top.classList.toggle('scrolled', window.scrollY > 4), { passive: true });
}
