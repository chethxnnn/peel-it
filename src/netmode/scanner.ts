import tokensCss from '../design/tokens.css?inline';
import scannerCss from './scanner.css?inline';
import { LABELS_SELECTOR, type NetInteraction, type NetOptions, type NetScope, type NetSessionMeta, type NetTarget, type NetUiChange, type SessionMode } from './types';
import { isPeelUi, overlayOpen } from '../shared/own-ui';
import { valueHash } from '../analysis/odata';

export interface PromptDefaults {
  filter?: string;
  scope?: NetScope;
  reload?: 'ask' | 'always' | 'never';
  includeSecrets?: boolean;
  consoleLevels?: 'errors' | 'all';
  ignoreThirdParty?: boolean;
  strict?: boolean;
}

const MODE_COPY: Record<SessionMode, { title: string; sub: string; hud: string; start: string }> = {
  network: {
    title: 'Network mode',
    sub: 'Records every request this tab makes while you use the page, in full, and ties each one to what you clicked and what it updated.',
    hud: 'Recording network',
    start: 'Start recording',
  },
  debug: {
    title: 'Debug mode',
    sub: 'Use your app as normal. Peel It records console errors, failed calls, browser issues and your steps, then writes a bug report your AI agent can act on. Press Mark bug when something goes wrong.',
    hud: 'Debugging',
    start: 'Start debugging',
  },
  combined: {
    title: 'Combined mode',
    sub: 'Use the component you peeled. Peel It records what it calls, what it renders and every error, and merges it with the capture into one Master File.',
    hud: 'Recording behaviour',
    start: 'Start',
  },
  raw: {
    title: 'Raw mode',
    sub: 'Records everything with no filter: every request, console message, action and UI change. You get one zip with every format (MD, HAR, OpenAPI, types, Postman, repro test, JSON, screenshots).',
    hud: 'Recording everything',
    start: 'Start raw recording',
  },
};
const BUG_GLYPH =
  '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M6 6.5a3 3 0 0 1 6 0M5 9h8M5.5 6.5h7v4a3.5 3.5 0 0 1-7 0v-4ZM9 7v7M3 6l2 1.5M15 6l-2 1.5M2.5 10h3M15.5 10h-3M3.5 14l2-1.5M14.5 14l-2-1.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const RAW_GLYPH =
  '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M3 4.5h12v9H3zM3 7.5h12M6 4.5v9" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';

/**
 * Network mode, the page half (content script):
 *
 *   - the prompt card: optional filter, scope, reload and secrets
 *   - the scanner: a full-screen scanning layer (beam, grid, rim,
 *     corner brackets, ripples) with a HUD pill - live count, the
 *     last call, the filter and Stop
 *   - the recorder of what the user does (clicks, typing, submits,
 *     keys) and which parts of the page change, streamed to the
 *     service worker so every call can be tied to its UI
 *
 * Everything sits in one closed shadow root; the layer never takes
 * pointer events except on the card and the HUD.
 */

const HOST_ID = 'peel-it-net-host';
const FLUSH_MS = 400;
const UI_DEBOUNCE_MS = 280;
const MAX_UI_PER_FLUSH = 10;
const MAX_UI_TOTAL = 4000;
const MAX_HTML = 3000;
const MAX_TEXT = 4000;
/**
 * v1.2: what the user types is masked by default (an email or a name is
 * personal data too). Only the "Include cookies, auth headers and what I
 * type" switch keeps it. Masked values keep their length as a hint.
 */
let keepTyped = false;
const FREE_TEXT = /^(text|email|search|tel|url|number|date|datetime-local|month|week|time|)$/;
export function maskTyped(value: string): string {
  return value.length === 0 ? '' : `<typed: ${value.length} chars>`;
}
const SENSITIVE = /pass|pwd|card|cc-?(num|csc|exp)|cvv|cvc|ssn|iban|otp|one-time|pin\b|secret|token/i;

let host: HTMLElement | null = null;
let shadow: ShadowRoot | null = null;
let root: HTMLElement | null = null;
let scanEl: HTMLElement | null = null;
let tickerEl: HTMLElement | null = null;
let countEl: HTMLElement | null = null;
let errEl: HTMLElement | null = null;
let lastCalls = 0;
let port: chrome.runtime.Port | null = null;
let pendingInteractions: NetInteraction[] = [];
let pendingUi: NetUiChange[] = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;
let observer: MutationObserver | null = null;
let mutated = new Set<Element>();
let uiTimer: ReturnType<typeof setTimeout> | null = null;
let uiTotal = 0;
let lastPoint: { x: number; y: number } | null = null;
/** Fields being typed in: recorded once typing pauses, or at once when
 * the user clicks, submits or presses Enter - stamped with the time of
 * the last keystroke so the timeline reads in the order it happened. */
let typing = new Map<Element, { timer: ReturnType<typeof setTimeout>; t: number }>();

function ensureHost(): { shadow: ShadowRoot; root: HTMLElement } {
  if (host && shadow && root && host.isConnected) return { shadow, root };
  host = document.createElement('div');
  host.id = HOST_ID;
  shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `${tokensCss}\n${scannerCss}`;
  root = document.createElement('div');
  root.className = 'root';
  shadow.append(style, root);
  document.documentElement.appendChild(host);
  return { shadow, root };
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}

function removeHostIfEmpty(): void {
  if (root && root.childElementCount === 0) {
    host?.remove();
    host = null;
    shadow = null;
    root = null;
  }
}

// -- the prompt card -----------------------------------------------------

const SEARCH_ICON =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 4h12M4 8h8M6.5 12h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const GLYPH =
  '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M2 6.5h9.5M8.5 3.5l3 3-3 3M16 11.5H6.5M9.5 8.5l-3 3 3 3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export function showNetPrompt(
  onStart: (opts: NetOptions) => Promise<string | null>,
  mode: SessionMode = 'network',
  defaults: PromptDefaults = {},
): void {
  const { root: r } = ensureHost();
  if (r.querySelector('.prompt')) return;
  const copy = MODE_COPY[mode];
  const veil = h('div', 'veil');
  const card = h('div', 'prompt');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', `Peel It ${copy.title}`);
  card.dataset['mode'] = mode;

  const head = h('div', 'head');
  const glyph = h('div', 'glyph');
  glyph.innerHTML = mode === 'debug' ? BUG_GLYPH : mode === 'raw' ? RAW_GLYPH : GLYPH;
  const titles = h('div', 'titles');
  titles.append(h('div', 'title', copy.title), h('div', 'sub', copy.sub));
  head.append(glyph, titles);

  const field = h('label', 'field');
  field.innerHTML = SEARCH_ICON;
  const input = h('input');
  input.type = 'text';
  input.placeholder = 'Filter (optional) - leave empty to record everything';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.value = defaults.filter ?? '';
  field.append(input);
  const filtered = mode === 'network';

  const syntax = h('div', 'syntax');
  for (const sample of ['/api/', 'graphql', '-analytics', 'method:POST', 'type:xhr', 'status:4xx']) {
    const b = h('button', '', sample);
    b.type = 'button';
    b.addEventListener('click', () => {
      input.value = `${input.value.trim()} ${sample}`.trim();
      input.focus();
    });
    syntax.append(b);
  }

  let scope: NetScope = mode === 'network' ? (defaults.scope ?? 'all') : 'all';
  const seg = h('div', 'seg');
  seg.dataset['v'] = scope;
  const thumb = h('div', 'seg-thumb');
  const allBtn = h('button', '', 'Every request');
  const apiBtn = h('button', '', 'API calls only');
  for (const [btn, value] of [
    [allBtn, 'all'],
    [apiBtn, 'api'],
  ] as const) {
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(value === scope));
    btn.addEventListener('click', () => {
      scope = value;
      seg.dataset['v'] = value;
      allBtn.setAttribute('aria-pressed', String(value === 'all'));
      apiBtn.setAttribute('aria-pressed', String(value === 'api'));
    });
  }
  seg.append(thumb, allBtn, apiBtn);

  const toggles = h('div', 'toggles');
  const mkToggle = (title: string, detail: string, checked: boolean): HTMLInputElement => {
    const label = h('label', 'toggle');
    const text = h('span', 'toggle-text');
    text.append(h('b', '', title), h('span', '', detail));
    const box = h('input');
    box.type = 'checkbox';
    box.checked = checked;
    const sw = h('span', 'switch');
    label.append(text, box, sw);
    toggles.append(label);
    return box;
  };
  const isLocal = /^(localhost|127\.|0\.0\.0\.0|\[::1\])|\.(test|local|localhost)$/.test(location.hostname);
  const reloadDefault = defaults.reload === 'always' || (defaults.reload !== 'never' && mode === 'debug' && isLocal);
  const reload = mkToggle('Reload the page first', 'Includes the calls the page makes while loading', reloadDefault);
  const allConsole =
    mode === 'network' ? null : mkToggle('Keep every console message', 'Off: errors and warnings only (less noise)', defaults.consoleLevels === 'all' || mode === 'raw');
  const secrets = mkToggle('Include cookies, auth headers and what I type', 'Off: their values are withheld, names and lengths kept', defaults.includeSecrets ?? false);

  const error = h('div', 'error');
  error.hidden = true;

  const foot = h('div', 'foot');
  const note = h('div', 'note', 'Chrome shows a "started debugging this browser" bar while recording. That is how Peel It reads the network, like DevTools does.');
  const actions = h('div', 'actions');
  const cancel = h('button', 'btn ghost', 'Cancel');
  cancel.type = 'button';
  const start = h('button', 'btn primary');
  start.type = 'button';
  start.innerHTML = `<span class="rec"></span>${copy.start}`;
  actions.append(cancel, start);
  foot.append(note, actions);

  if (filtered) card.append(head, field, syntax, seg, toggles, error, foot);
  else card.append(head, toggles, error, foot);
  r.append(veil, card);
  requestAnimationFrame(() => (filtered ? input.focus() : start.focus()));

  const close = (): void => {
    window.removeEventListener('keydown', onKey, true);
    veil.classList.add('out');
    card.classList.add('out');
    setTimeout(() => {
      veil.remove();
      card.remove();
      removeHostIfEmpty();
    }, 230);
  };
  const go = async (): Promise<void> => {
    start.disabled = true;
    error.hidden = true;
    const failure = await onStart({
      filter: filtered ? input.value.trim() : '',
      scope,
      reload: reload.checked,
      includeSecrets: secrets.checked,
      mode,
      consoleLevels: allConsole?.checked ? 'all' : 'errors',
      ignoreThirdParty: defaults.ignoreThirdParty ?? true,
      strict: defaults.strict ?? false,
    });
    if (failure !== null) {
      error.textContent = failure;
      error.hidden = false;
      start.disabled = false;
      return;
    }
    close();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      void go();
    }
  };
  window.addEventListener('keydown', onKey, true);
  // Keep the page from reacting to typing in the card.
  for (const type of ['keydown', 'keyup', 'keypress', 'input']) {
    card.addEventListener(type, (e) => e.stopPropagation());
  }
  veil.addEventListener('click', close);
  cancel.addEventListener('click', close);
  start.addEventListener('click', () => void go());
}

// -- the scanner -----------------------------------------------------------

export function isScanning(): boolean {
  return scanEl !== null;
}

export function mountScanner(meta: NetSessionMeta, onStop: () => void, freshPage: boolean): void {
  if (scanEl !== null) return;
  keepTyped = meta.options.includeSecrets === true;
  const { root: r } = ensureHost();
  const scan = h('div', 'scan');
  scan.append(h('div', 'rim'), h('div', 'grid'), h('div', 'beam'));
  for (const c of ['tl', 'tr', 'bl', 'br']) scan.append(h('div', `corner ${c}`));

  const hud = h('div', 'hud');
  hud.setAttribute('role', 'status');
  const main = h('div', 'hud-main');
  const mode = meta.options.mode ?? 'network';
  const title = h('div', 'hud-title');
  title.append(`${MODE_COPY[mode].hud} · `);
  countEl = h('span', 'count', `${meta.counts.calls} calls`);
  title.append(countEl);
  if (mode !== 'network') {
    errEl = h('span', 'errs', '');
    title.append(errEl);
  }
  tickerEl = h('div', 'ticker');
  tickerEl.append(h('span', '', 'Use the page - every request is being captured'));
  main.append(title, tickerEl);
  hud.append(h('span', 'live'), main);
  if (meta.options.filter.trim() !== '') {
    const f = h('span', 'hud-filter', meta.options.filter);
    f.title = `Filter: ${meta.options.filter}`;
    hud.append(f);
  }
  if (mode !== 'network') {
    const mark = h('button', 'hud-mark');
    mark.type = 'button';
    mark.title = 'Mark this moment as the bug (takes a screenshot)';
    mark.innerHTML = `${BUG_GLYPH}<span>Mark bug</span>`;
    const noteBox = h('input', 'hud-note');
    noteBox.type = 'text';
    noteBox.placeholder = 'What went wrong? Enter to save';
    noteBox.hidden = true;
    for (const t of ['keydown', 'keyup', 'keypress', 'input']) noteBox.addEventListener(t, (e) => e.stopPropagation());
    noteBox.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        if (e.key === 'Enter' && noteBox.value.trim())
          void chrome.runtime.sendMessage({ type: 'peel:net-mark-note', note: noteBox.value.trim() }).catch(() => undefined);
        noteBox.value = '';
        noteBox.hidden = true;
      }
    });
    mark.addEventListener('click', () => {
      // Mark first (the screenshot must show the bug, not a note box).
      void chrome.runtime.sendMessage({ type: 'peel:net-mark', note: '' }).catch(() => undefined);
      mark.classList.add('done');
      setTimeout(() => {
        mark.classList.remove('done');
        noteBox.hidden = false;
        noteBox.focus();
      }, 450);
    });
    hud.append(mark, noteBox);
  }
  const stop = h('button', 'hud-stop');
  stop.type = 'button';
  stop.innerHTML = '<i></i>Stop';
  stop.addEventListener('click', () => {
    stop.disabled = true;
    stop.lastChild && (stop.lastChild.textContent = 'Writing…');
    onStop();
  });
  hud.append(stop);
  scan.append(hud);
  r.append(scan);
  scanEl = scan;
  lastCalls = meta.counts.calls;
  startRecording(freshPage);
}

export function updateScanner(counts: NetSessionMeta['counts'], recent: string[]): void {
  if (scanEl === null) return;
  if (countEl) countEl.textContent = `${counts.calls} call${counts.calls === 1 ? '' : 's'}`;
  if (errEl) {
    const e = counts.errors ?? 0;
    errEl.textContent = e > 0 ? ` · ${e} error${e === 1 ? '' : 's'}` : '';
    errEl.classList.toggle('has', e > 0);
  }
  if (counts.calls > lastCalls) {
    lastCalls = counts.calls;
    const flash = h('div', 'flash');
    scanEl.append(flash);
    setTimeout(() => flash.remove(), 720);
    if (lastPoint !== null) {
      const ripple = h('div', 'ripple');
      ripple.style.left = `${lastPoint.x}px`;
      ripple.style.top = `${lastPoint.y}px`;
      scanEl.append(ripple);
      setTimeout(() => ripple.remove(), 920);
      lastPoint = null;
    }
  }
  const latest = recent[recent.length - 1];
  if (latest !== undefined && tickerEl !== null) {
    const current = tickerEl.lastElementChild;
    if (current?.textContent !== latest) {
      current?.classList.add('old');
      const span = h('span', '', latest);
      tickerEl.append(span);
      setTimeout(() => {
        while (tickerEl && tickerEl.childElementCount > 1) tickerEl.firstElementChild?.remove();
      }, 340);
    }
  }
}

export async function endScanner(): Promise<void> {
  stopRecording();
  flush();
  const scan = scanEl;
  scanEl = null;
  if (scan === null) return;
  scan.classList.add('out');
  await new Promise((res) => setTimeout(res, 520));
  scan.remove();
  removeHostIfEmpty();
}

// -- recording what the user does and what changes ------------------------

function cssPath(el: Element): string {
  const parts: string[] = [];
  let node: Element | null = el;
  while (node !== null && node !== document.body && parts.length < 5) {
    let part = node.tagName.toLowerCase();
    if (node.id !== '' && !/\d{3,}/.test(node.id)) {
      parts.unshift(`${part}#${CSS.escape(node.id)}`);
      break;
    }
    const classes = [...node.classList].filter((c) => !/\d{3,}|^(is|has)-/.test(c)).slice(0, 2);
    if (classes.length > 0) part += classes.map((c) => `.${CSS.escape(c)}`).join('');
    const parent: Element | null = node.parentElement;
    if (parent !== null) {
      const same = [...parent.children].filter((c) => c.tagName === node?.tagName);
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
    }
    parts.unshift(part);
    node = parent;
  }
  return parts.join(' > ');
}

// -- sturdy locators (v1.2) ------------------------------------------------

const ROLE_SEL: Record<string, string> = {
  button: 'button,[role="button"],input[type="button"],input[type="submit"],input[type="reset"]',
  link: 'a[href],[role="link"]',
  textbox: 'input:not([type]),input[type="text"],input[type="email"],input[type="search"],input[type="tel"],input[type="url"],input[type="number"],input[type="password"],textarea,[role="textbox"]',
  checkbox: 'input[type="checkbox"],[role="checkbox"]',
  radio: 'input[type="radio"],[role="radio"]',
  combobox: 'select,[role="combobox"]',
  tab: '[role="tab"]',
  menuitem: '[role="menuitem"]',
  option: '[role="option"]',
  switch: '[role="switch"]',
};

function roleOf(el: Element): string | null {
  const explicit = el.getAttribute('role');
  if (explicit !== null && explicit in ROLE_SEL) return explicit;
  for (const [role, sel] of Object.entries(ROLE_SEL)) if (el.matches(sel)) return role;
  return null;
}

function clean(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

function labelText(el: Element): string {
  if (el.id !== '') {
    const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (l !== null) return clean(l.textContent);
  }
  const wrap = el.closest('label');
  return wrap !== null ? clean(wrap.textContent) : '';
}

/** Accessible name, close to what Playwright computes (never a typed value). */
function nameOf(el: Element): string {
  const aria = clean(el.getAttribute('aria-label'));
  if (aria !== '') return aria;
  const by = el.getAttribute('aria-labelledby');
  if (by !== null) {
    const t = clean(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' '));
    if (t !== '') return t;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    const l = labelText(el);
    if (l !== '') return l;
    if (el instanceof HTMLInputElement && /^(button|submit|reset)$/.test(el.type)) return clean(el.value);
    return clean(el.getAttribute('title'));
  }
  const text = clean((el as HTMLElement).innerText ?? el.textContent);
  if (text !== '') return text;
  return clean(el.getAttribute('title') ?? el.querySelector('img[alt]')?.getAttribute('alt'));
}

function q(text: string): string {
  return JSON.stringify(text);
}

const AUTO_ID = /\d{3,}|^:r|^(ember|react|ng-|mui-|radix-|headlessui-)|[a-f0-9]{8,}/i;

export function sturdyLocator(el: Element): string | undefined {
  for (const attr of ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa']) {
    const v = el.getAttribute(attr);
    if (v !== null && v !== '' && document.querySelectorAll(`[${attr}="${CSS.escape(v)}"]`).length === 1)
      return attr === 'data-testid' ? `page.getByTestId(${q(v)})` : `page.locator(${q(`[${attr}="${v}"]`)})`;
  }
  if (el.id !== '' && !AUTO_ID.test(el.id) && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1)
    return `page.locator(${q(`#${el.id}`)})`;
  const role = roleOf(el);
  const name = nameOf(el);
  if (role !== null && name !== '' && name.length <= 60) {
    const sel = ROLE_SEL[role] as string;
    const same = [...document.querySelectorAll(sel)].filter((x) => roleOf(x) === role && nameOf(x) === name && !isPeelUi(x));
    if (same.length === 1) return `page.getByRole(${q(role)}, { name: ${q(name)}, exact: true })`;
    const idx = same.indexOf(el);
    if (same.length > 1 && same.length <= 4 && idx >= 0)
      return `page.getByRole(${q(role)}, { name: ${q(name)}, exact: true }).nth(${idx})`;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const ph = clean(el.getAttribute('placeholder'));
    if (ph !== '' && document.querySelectorAll(`[placeholder="${CSS.escape(ph)}"]`).length === 1) return `page.getByPlaceholder(${q(ph)}, { exact: true })`;
    const name2 = clean(el.getAttribute('name'));
    if (name2 !== '' && document.querySelectorAll(`[name="${CSS.escape(name2)}"]`).length === 1) return `page.locator(${q(`[name="${name2}"]`)})`;
  }
  return undefined;
}

function labelFor(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = el.id !== '' ? `#${el.id}` : '';
  const cls = [...el.classList].slice(0, 2).map((c) => `.${c}`).join('');
  const aria = el.getAttribute('aria-label');
  const text = (aria ?? (el as HTMLElement).innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return `${tag}${id}${cls}${text !== '' ? ` "${text}"` : ''}`;
}

function safePairs(el: Element): { label: string; value: string }[] | undefined {
  try {
    const p = labelPairs(el);
    return p.length > 0 ? p : undefined;
  } catch {
    return undefined;
  }
}

function safeLocator(el: Element): string | undefined {
  try {
    return sturdyLocator(el);
  } catch {
    return undefined;
  }
}

function scrubHtml(el: Element): string {
  let html = el.outerHTML;
  html = html.replace(/<script[\s\S]*?<\/script>/gi, '<script>…</script>').replace(/<style[\s\S]*?<\/style>/gi, '<style>…</style>');
  html = html.replace(/(<input[^>]*type="password"[^>]*?)\svalue="[^"]*"/gi, '$1 value="<withheld>"');
  if (!keepTyped) {
    html = html.replace(/(<input\b(?![^>]*type="(?:checkbox|radio|button|submit|hidden|reset)")[^>]*?)\svalue="([^"]*)"/gi, (_m, head: string, v: string) => `${head} value="${maskTyped(v)}"`);
    html = html.replace(/(<textarea\b[^>]*>)([\s\S]*?)(<\/textarea>)/gi, (_m, a: string, v: string, b: string) => `${a}${maskTyped(v)}${b}`);
  }
  html = html.replace(/\s(src|href)="data:[^"]{200,}"/gi, ' $1="data:…"');
  html = html.replace(/<svg[\s\S]*?<\/svg>/gi, (m) => (m.length > 400 ? '<svg>…</svg>' : m));
  return html.length > MAX_HTML ? `${html.slice(0, MAX_HTML)}\n<!-- … ${html.length - MAX_HTML} more characters -->` : html;
}

function targetOf(el: Element): NetTarget {
  const rect = el.getBoundingClientRect();
  return {
    label: labelFor(el),
    selector: cssPath(el),
    locator: safeLocator(el),
    role: el.getAttribute('role'),
    text: ((el as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
    html: scrubHtml(el),
  };
}

function actionable(el: Element): Element {
  return (
    el.closest(
      'a,button,input,select,textarea,label,summary,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[role="switch"],[onclick],[tabindex]',
    ) ?? el
  );
}

function isOurs(el: EventTarget | null): boolean {
  // Any Peel It UI (scanner, overlay, chips, toasts), and anything at all while
  // the peel overlay is open: picking an element is not a user action on the page.
  return isPeelUi(el) || overlayOpen();
}

function fieldValue(el: Element): string | null {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) {
    if ((el as HTMLElement).isContentEditable) {
      const text = ((el as HTMLElement).innerText ?? '').slice(0, 300);
      return keepTyped ? text : maskTyped(text);
    }
    return null;
  }
  if (el instanceof HTMLInputElement) {
    if (el.type === 'password') return '<withheld>';
    if (el.type === 'checkbox' || el.type === 'radio') return el.checked ? 'checked' : 'unchecked';
  }
  const marker = `${el.name} ${el.id} ${el.getAttribute('autocomplete') ?? ''}`;
  if (SENSITIVE.test(marker)) return '<withheld>';
  const typed = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && FREE_TEXT.test(el.type));
  if (typed && !keepTyped) return maskTyped(el.value);
  return el.value.slice(0, 300);
}

function fieldFacts(el: Element | null): Partial<NetInteraction> {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) return {};
  if (el instanceof HTMLInputElement && (el.type === 'password' || /^(checkbox|radio|button|submit)$/.test(el.type))) return {};
  if (SENSITIVE.test(`${el.name} ${el.id} ${el.getAttribute('autocomplete') ?? ''}`)) return {};
  const label = safeName(el) || clean(el.getAttribute('placeholder')) || clean(el.getAttribute('name'));
  return el.value !== '' && label !== '' ? { fieldLabel: label.slice(0, 60), valueHash: valueHash(el.value.trim()) } : {};
}

function safeName(el: Element): string {
  try {
    return nameOf(el);
  } catch {
    return '';
  }
}

const SHORT_LABEL = /^[^\d\n]{2,40}$/;

/**
 * v1.2: label/value pairs a region shows, for the OData field map.
 * Table cells take their column header; "Label: value" layouts take the
 * label beside them; labelled inputs give a hash of their value only.
 */
function labelPairs(root: Element, max = 120): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  const add = (label: string, value: string): void => {
    const l = clean(label).replace(/[:*]\s*$/, '').trim();
    const v = clean(value);
    if (l === '' || v === '' || l === v || v.length > 80 || !SHORT_LABEL.test(l) || out.length >= max) return;
    out.push({ label: l, value: v });
  };
  for (const cell of root.querySelectorAll('td,[role="gridcell"],[role="cell"]')) {
    if (out.length >= max) break;
    const row = cell.parentElement;
    const table = cell.closest('table,[role="grid"],[role="table"]');
    if (row === null || table === null) continue;
    const idx = [...row.children].indexOf(cell);
    const heads = table.querySelectorAll('thead th, [role="columnheader"]');
    const head = heads[idx];
    if (head !== undefined) add(head.textContent ?? '', (cell as HTMLElement).innerText ?? cell.textContent ?? '');
  }
  for (const dt of root.querySelectorAll('dt,label')) {
    const next = dt.nextElementSibling;
    if (next !== null && !(next.querySelector('input,select,textarea'))) add(dt.textContent ?? '', (next as HTMLElement).innerText ?? '');
  }
  const leaves = [...root.querySelectorAll('span,p,div,strong,b,a,h3,h4,h5,h6')].filter((e) => e.childElementCount === 0).slice(0, 600);
  for (const leaf of leaves) {
    if (out.length >= max) break;
    const prev = leaf.previousElementSibling;
    const value = leaf.textContent ?? '';
    if (prev !== null && prev.childElementCount === 0) {
      add(prev.textContent ?? '', value);
      continue;
    }
    const parent = leaf.parentElement;
    const pPrev = parent?.previousElementSibling;
    if (parent !== null && parent.childElementCount === 1 && pPrev && pPrev.childElementCount === 0) add(pPrev.textContent ?? '', value);
  }
  for (const input of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input,textarea,select')) {
    const f = fieldFacts(input);
    if (f.fieldLabel && f.valueHash && out.length < max) out.push({ label: f.fieldLabel, value: `#${f.valueHash}` });
  }
  return out;
}

function pushInteraction(kind: NetInteraction['kind'], el: Element | null, extra: Partial<NetInteraction> = {}): void {
  const facts = kind === 'input' || kind === 'change' ? fieldFacts(el) : {};
  pendingInteractions.push({
    ...facts,
    sessionId: '',
    t: Date.now(),
    kind,
    target: el !== null ? targetOf(el) : null,
    value: null,
    key: null,
    pageUrl: location.href,
    ...extra,
  });
}

function commitTyping(el: Element): void {
  const entry = typing.get(el);
  if (entry === undefined) return;
  clearTimeout(entry.timer);
  typing.delete(el);
  pushInteraction('input', el, { value: fieldValue(el), t: entry.t });
}

function commitAllTyping(): void {
  for (const el of [...typing.keys()]) commitTyping(el);
}

const onClick = (e: MouseEvent): void => {
  if (isOurs(e.target) || !(e.target instanceof Element)) return;
  commitAllTyping();
  lastPoint = { x: e.clientX, y: e.clientY };
  pushInteraction('click', actionable(e.target));
};

const onInput = (e: Event): void => {
  const el = e.target;
  if (!(el instanceof Element) || isOurs(el)) return;
  const prev = typing.get(el);
  if (prev !== undefined) clearTimeout(prev.timer);
  const r = el.getBoundingClientRect();
  lastPoint = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  typing.set(el, { t: Date.now(), timer: setTimeout(() => commitTyping(el), 650) });
};

const onChange = (e: Event): void => {
  const el = e.target;
  if (!(el instanceof Element) || isOurs(el)) return;
  if (el instanceof HTMLInputElement && (el.type === 'text' || el.type === 'search' || el.type === 'email')) return;
  pushInteraction('change', el, { value: fieldValue(el) });
};

const onSubmit = (e: Event): void => {
  if (!(e.target instanceof Element) || isOurs(e.target)) return;
  commitAllTyping();
  pushInteraction('submit', e.target);
};

const onKey = (e: KeyboardEvent): void => {
  if (isOurs(e.target) || !(e.target instanceof Element)) return;
  if (!['Enter', 'Escape', 'Tab'].includes(e.key)) return;
  commitAllTyping();
  pushInteraction('key', e.target, { key: e.key });
};

function significant(el: Element): boolean {
  const tag = el.tagName;
  return !['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE'].includes(tag) && !isPeelUi(el);
}

function recordUi(): void {
  uiTimer = null;
  if (uiTotal >= MAX_UI_TOTAL) {
    mutated.clear();
    return;
  }
  const roots = [...mutated].filter((el) => el.isConnected && significant(el));
  mutated = new Set();
  // Keep only the outermost changed regions.
  const outer = roots.filter((el) => !roots.some((o) => o !== el && o.contains(el)));
  for (const el of outer.slice(0, MAX_UI_PER_FLUSH)) {
    const text = ((el as HTMLElement).innerText ?? el.textContent ?? '').trim();
    if (text === '') continue;
    pendingUi.push({
      sessionId: '',
      t: Date.now(),
      label: labelFor(el),
      selector: cssPath(el),
      text: text.slice(0, MAX_TEXT),
      html: scrubHtml(el),
      pageUrl: location.href,
      pairs: safePairs(el),
    });
    uiTotal += 1;
  }
}

function onMutations(records: MutationRecord[]): void {
  for (const rec of records) {
    let target: Node | null = rec.target;
    if (rec.type === 'characterData') target = rec.target.parentElement;
    if (!(target instanceof Element)) continue;
    if (target === document.body || target === document.documentElement) {
      for (const n of rec.addedNodes) if (n instanceof Element) mutated.add(n);
      continue;
    }
    mutated.add(target);
  }
  if (uiTimer === null) uiTimer = setTimeout(recordUi, UI_DEBOUNCE_MS);
}

function flush(): void {
  if (port === null) return;
  if (pendingInteractions.length === 0 && pendingUi.length === 0) {
    port.postMessage({ type: 'ping' });
    return;
  }
  try {
    port.postMessage({ type: 'batch', interactions: pendingInteractions, ui: pendingUi });
    pendingInteractions = [];
    pendingUi = [];
  } catch {
    // worker restarting: keep the batch for the next flush
  }
}

function connect(): void {
  try {
    port = chrome.runtime.connect({ name: 'peel-net' });
    port.onDisconnect.addListener(() => {
      port = null;
      if (scanEl !== null) setTimeout(connect, 300);
    });
  } catch {
    port = null;
  }
}

/** v1.2: what the screen shows, as label/value pairs (data rendered before recording began is otherwise missed). */
function snapshotLabels(): void {
  if (document.body === null) return;
  const pairs = safePairs(document.body);
  if (pairs === undefined) return;
  pendingUi.push({ sessionId: '', t: Date.now(), label: 'labels on screen', selector: LABELS_SELECTOR, text: '', html: '', pageUrl: location.href, pairs });
}

let snapTimer: ReturnType<typeof setTimeout> | null = null;

function startRecording(freshPage: boolean): void {
  connect();
  snapTimer = setTimeout(snapshotLabels, 2500);
  if (freshPage) pushInteraction('navigate', null);
  window.addEventListener('click', onClick, true);
  window.addEventListener('input', onInput, true);
  window.addEventListener('change', onChange, true);
  window.addEventListener('submit', onSubmit, true);
  window.addEventListener('keydown', onKey, true);
  observer = new MutationObserver(onMutations);
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  flushTimer = setInterval(flush, FLUSH_MS);
}

function stopRecording(): void {
  if (snapTimer !== null) clearTimeout(snapTimer);
  snapTimer = null;
  try {
    snapshotLabels();
  } catch {
    // never block a stop
  }
  window.removeEventListener('click', onClick, true);
  window.removeEventListener('input', onInput, true);
  window.removeEventListener('change', onChange, true);
  window.removeEventListener('submit', onSubmit, true);
  window.removeEventListener('keydown', onKey, true);
  observer?.disconnect();
  observer = null;
  if (uiTimer !== null) {
    clearTimeout(uiTimer);
    recordUi();
  }
  if (flushTimer !== null) clearInterval(flushTimer);
  flushTimer = null;
  commitAllTyping();
  typing = new Map();
  flush();
  const p = port;
  port = null;
  setTimeout(() => p?.disconnect(), 200);
}
