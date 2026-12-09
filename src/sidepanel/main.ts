import '@fontsource-variable/inter/wght.css';
import '../design/tokens.css';
import './panel.css';
import { initDock } from './dock';
import { registerDesignSource } from './design-panel';
import { copyBar, initFeed, moreFiles, registerSource, type FeedEntry } from './feed';
import { loadSettings } from '../shared/settings';
import {
  JOBS_INDEX_KEY,
  isCaptureStub,
  jobStorageKey,
  type CaptureJob,
  type StoredJobRecord,
} from '../shared/evidence';
import { hostnameOf, isStoredJobRecord, recordToEntry, type EntryView } from './job-view';
import { approxTokens, buildInsights, type Insights } from './insights';
import { registerNetSource } from './net-panel';
import { compactMagicMd } from '../generate/generate';

/**
 * Side panel wiring (v0.8 redesign). Display decisions stay in the pure
 * job-view and insights modules; this file reads session storage,
 * renders, and handles clicks. Data flow is push, not poll: render on
 * load and whenever chrome.storage.onChanged reports a job or
 * Deep Watch arm change in the session area.
 *
 * History is session-only by construction: this file reads and listens
 * to chrome.storage.session exclusively.
 *
 * Motion: entrance animations run only for entries that are new to
 * this view, and expand/collapse animations only on the user's own
 * click, so a storage-driven re-render never makes the list twitch.
 */

const $ = <T extends Element>(selector: string): T => {
  const node = document.querySelector<T>(selector);
  if (node === null) throw new Error(`Peel It panel: missing ${selector}`);
  return node;
};

const watchBanner = $<HTMLElement>('.watch-banner');
const watchStop = $<HTMLButtonElement>('.watch-stop');

type Tab = 'tokens' | 'md' | 'stages';

let recordsById = new Map<string, StoredJobRecord>();
let watchingJobId: string | null = null;
const openSections = new Set<string>();
const tabById = new Map<string, Tab>();

// -- icons (static, our own markup) ---------------------------------------

const ICON = {
  copy: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.5 3.5v-.2A1.3 1.3 0 0 0 9.2 2H3.8A1.3 1.3 0 0 0 2.5 3.3v5.4a1.3 1.3 0 0 0 1.3 1.3h.2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  check: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  download: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 2.5v8M4.8 7.6 8 10.8l3.2-3.2M3 13.5h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  pack: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2.5 5 8 2.5 13.5 5v6L8 13.5 2.5 11z M2.5 5 8 7.5 13.5 5 M8 7.5v6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  json: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M5.5 2.5c-1.5 0-2 .7-2 2v1.3c0 .9-.5 1.5-1.3 1.7v1c.8.2 1.3.8 1.3 1.7v1.3c0 1.3.5 2 2 2M10.5 2.5c1.5 0 2 .7 2 2v1.3c0 .9.5 1.5 1.3 1.7v1c-.8.2-1.3.8-1.3 1.7v1.3c0 1.3-.5 2-2 2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  eye: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M1.8 8S4.2 3.5 8 3.5 14.2 8 14.2 8 11.8 12.5 8 12.5 1.8 8 1.8 8z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="2" fill="currentColor"/></svg>',
  chevron: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  compact: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 4h10M3 8h6M3 12h8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  region: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};

// -- small DOM helpers ------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconButton(icon: string, label: string, onClick: (b: HTMLButtonElement) => void): HTMLButtonElement {
  const button = el('button', 'btn btn-icon');
  button.type = 'button';
  button.innerHTML = icon;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => onClick(button));
  return button;
}

/** Confirm an action in place: the icon or label morphs to a check, then back. */
function confirm(button: HTMLButtonElement, ok: boolean, text?: string): void {
  const before = button.innerHTML;
  button.classList.add(ok ? 'is-done' : 'is-failed');
  button.innerHTML = ok ? ICON.check + (text !== undefined ? `<span>${text}</span>` : '') : '<span>Failed</span>';
  button.disabled = true;
  window.setTimeout(() => {
    button.classList.remove('is-done', 'is-failed');
    button.innerHTML = before;
    button.disabled = false;
  }, 1300);
}

async function copyText(button: HTMLButtonElement, text: string, doneText?: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    confirm(button, true, doneText);
  } catch {
    confirm(button, false);
  }
}

// -- storage ------------------------------------------------------------------

async function refreshWatchState(): Promise<void> {
  const all = await chrome.storage.session.get(null);
  watchingJobId = null;
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith('peel:deep-arm:')) {
      watchingJobId = (value as { jobId?: string }).jobId ?? null;
    }
  }
}

async function loadRecords(): Promise<StoredJobRecord[]> {
  const indexStored = await chrome.storage.session.get(JOBS_INDEX_KEY);
  const rawIndex: unknown = indexStored[JOBS_INDEX_KEY];
  const ids = Array.isArray(rawIndex) ? rawIndex.filter((v): v is string => typeof v === 'string') : [];
  await refreshWatchState();
  if (ids.length === 0) return [];
  const stored = await chrome.storage.session.get(ids.map(jobStorageKey));
  const records: StoredJobRecord[] = [];
  for (const id of ids) {
    const value: unknown = stored[jobStorageKey(id)];
    if (isStoredJobRecord(value)) records.push(value);
  }
  return records;
}

async function sendDeep(message: { type: string; jobId: string }): Promise<{ ok: boolean; error: string | null }> {
  try {
    const response: unknown = await chrome.runtime.sendMessage(message);
    if (typeof response === 'object' && response !== null && typeof (response as { ok?: unknown }).ok === 'boolean') {
      return response as { ok: boolean; error: string | null };
    }
  } catch {
    // fall through
  }
  return { ok: false, error: 'The extension did not answer.' };
}

// -- downloads ------------------------------------------------------------------

async function downloadBlob(text: string, type: string, filename: string): Promise<void> {
  const url = URL.createObjectURL(new Blob([text], { type }));
  try {
    await chrome.downloads.download({ url, filename, saveAs: false });
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

async function downloadEvidencePack(job: CaptureJob): Promise<void> {
  const stamp = job.evidence.captureFacts.capturedAt.replace(/[:.]/g, '-');
  await downloadBlob(JSON.stringify(job.evidence, null, 2), 'application/json', `peel-evidence-${stamp}.json`);
  if (job.screenshotDataUrl !== null) {
    await chrome.downloads.download({ url: job.screenshotDataUrl, filename: `peel-screenshot-${stamp}.png`, saveAs: false });
  }
}

// -- expandable regions -----------------------------------------------------------

/** A height-animating wrapper (grid rows 0fr -> 1fr). */
function reveal(open: boolean): { outer: HTMLDivElement; inner: HTMLDivElement } {
  const outer = el('div', 'reveal');
  outer.dataset.open = String(open);
  const inner = el('div', 'reveal-inner');
  outer.append(inner);
  return { outer, inner };
}

function setOpen(outer: HTMLElement, trigger: HTMLElement, open: boolean): void {
  outer.classList.add('animating');
  outer.dataset.open = String(open);
  trigger.setAttribute('aria-expanded', String(open));
  window.setTimeout(() => outer.classList.remove('animating'), 520);
}

// -- token views ---------------------------------------------------------------------

function tokenSection(
  jobId: string,
  key: string,
  title: string,
  meta: string,
  build: (body: HTMLElement) => void,
): HTMLElement {
  const id = `${jobId}:${key}`;
  if (!openSections.has(`${id}:closed`) && !openSections.has(id) && key === 'colours') openSections.add(id);
  const open = openSections.has(id);
  const section = el('section', 'tk');
  const head = el('button', 'tk-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(open));
  head.append(el('span', 'tk-title', title), el('span', 'tk-meta', meta));
  const chev = el('span', 'chev');
  chev.innerHTML = ICON.chevron;
  head.append(chev);
  const { outer, inner } = reveal(open);
  const body = el('div', 'tk-body');
  build(body);
  inner.append(body);
  head.addEventListener('click', () => {
    const next = !openSections.has(id);
    if (next) {
      openSections.add(id);
      openSections.delete(`${id}:closed`);
    } else {
      openSections.delete(id);
      openSections.add(`${id}:closed`);
    }
    setOpen(outer, head, next);
  });
  section.append(head, outer);
  return section;
}

function pill(text: string, className = 'pill'): HTMLElement {
  return el('span', className, text);
}

function buildTokens(job: CaptureJob, insights: Insights): HTMLElement {
  const wrap = el('div', 'tokens');

  if (insights.swatches.length > 0) {
    wrap.append(
      tokenSection(job.id, 'colours', 'Colours', `${insights.swatches.length} tokens`, (body) => {
        const list = el('div', 'swatches');
        for (const s of insights.swatches) {
          const row = el('button', 'swatch');
          row.type = 'button';
          row.title = `Copy ${s.hex}`;
          const chip = el('span', 'sw');
          chip.style.background = s.css;
          row.append(chip, el('span', 'sw-hex', s.alphaPct !== null ? `${s.hex} · ${s.alphaPct}%` : s.hex));
          row.append(el('span', 'sw-count', `${s.count} ${s.count === 1 ? 'use' : 'uses'}`));
          row.addEventListener('click', () => {
            void navigator.clipboard.writeText(s.hex).then(
              () => {
                row.classList.add('copied');
                window.setTimeout(() => row.classList.remove('copied'), 900);
              },
              () => undefined,
            );
          });
          list.append(row);
        }
        body.append(list);
      }),
    );
  }

  if (insights.fonts.length > 0) {
    const sizes = new Set(insights.fonts.flatMap((f) => f.sizesPx));
    wrap.append(
      tokenSection(
        job.id,
        'type',
        'Typography',
        `${insights.fonts.length} ${insights.fonts.length === 1 ? 'font' : 'fonts'}, ${sizes.size} sizes`,
        (body) => {
          for (const font of insights.fonts) {
            const spec = el('div', 'specimen');
            const aa = el('span', 'aa', 'Aa');
            aa.style.fontFamily = `"${font.family}", var(--peel-font-sans)`;
            const info = el('div', 'spec-info');
            info.append(el('span', 'spec-name', font.family), el('span', 'spec-sub', `${font.count} text ${font.count === 1 ? 'element' : 'elements'}`));
            spec.append(aa, info);
            body.append(spec);
            const rows = el('div', 'pill-rows');
            const sizeRow = el('div', 'pill-row');
            for (const size of font.sizesPx) sizeRow.append(pill(`${size}px`));
            const weightRow = el('div', 'pill-row');
            for (const weight of font.weights) weightRow.append(pill(String(weight), 'pill pill-quiet'));
            rows.append(sizeRow, weightRow);
            body.append(rows);
          }
        },
      ),
    );
  }

  if (insights.spacingPx.length + insights.radii.length + insights.shadows.length > 0) {
    wrap.append(
      tokenSection(job.id, 'space', 'Spacing and shape', `${insights.spacingPx.length} steps`, (body) => {
        if (insights.spacingPx.length > 0) {
          body.append(el('p', 'tk-label', 'Spacing'));
          const scale = el('div', 'space-scale');
          const max = Math.max(...insights.spacingPx, 1);
          for (const v of insights.spacingPx) {
            const row = el('div', 'space-row');
            const bar = el('span', 'space-bar');
            bar.style.width = `${Math.max(4, (v / max) * 100)}%`;
            row.append(el('span', 'space-v', `${v}px`), bar);
            scale.append(row);
          }
          body.append(scale);
        }
        if (insights.radii.length > 0) {
          body.append(el('p', 'tk-label', 'Corner radii'));
          const row = el('div', 'radii');
          for (const r of insights.radii.slice(0, 8)) {
            const item = el('div', 'radius');
            const box = el('span', 'radius-box');
            box.style.borderRadius = r;
            item.append(box, el('span', 'radius-v', r));
            row.append(item);
          }
          body.append(row);
        }
        if (insights.shadows.length > 0) {
          body.append(el('p', 'tk-label', 'Shadows'));
          const row = el('div', 'shadows');
          for (const s of insights.shadows) {
            const item = el('div', 'shadow');
            const box = el('span', 'shadow-box');
            box.style.boxShadow = s;
            item.append(box, el('code', 'shadow-v', s));
            row.append(item);
          }
          body.append(row);
        }
      }),
    );
  }

  const stackMeta =
    insights.bundlesSearched > 0
      ? `${insights.stack.length} found in ${insights.bundlesSearched} ${insights.bundlesSearched === 1 ? 'bundle' : 'bundles'}`
      : 'not searched';
  wrap.append(
    tokenSection(job.id, 'stack', 'Stack', stackMeta, (body) => {
      if (insights.stack.length === 0) {
        body.append(el('p', 'tk-empty', 'No framework or service markers found in the fetched bundles.'));
      } else {
        const row = el('div', 'pill-row');
        for (const item of insights.stack) row.append(pill(item.label, 'pill pill-stack'));
        body.append(row);
      }
      const facts: string[] = [];
      if (insights.componentHits > 0) facts.push(`${insights.componentHits} bundle hits for this component's own ids and classes`);
      if (insights.liveCalls !== null) facts.push(`Deep Watch: ${insights.liveCalls.matched} of ${insights.liveCalls.all} live calls matched`);
      for (const f of facts) body.append(el('p', 'tk-fact', f));
    }),
  );
  return wrap;
}

function buildMd(job: CaptureJob): HTMLElement {
  const wrap = el('div', 'md');
  if (job.markdown === null) {
    wrap.append(el('p', 'tk-empty', 'The component file was not written for this capture. The evidence was saved.'));
    return wrap;
  }
  const meta = el('div', 'md-meta');
  meta.append(el('span', 'md-file', job.mdFileName ?? 'peel-it-capture.md'), el('span', 'md-size', approxTokens(job.markdown)));
  const pre = el('pre', 'md-pre');
  // The evidence half is what is specific to this capture; start there.
  const at = job.markdown.indexOf('## §1');
  pre.textContent = at > 0 ? job.markdown.slice(at) : job.markdown;
  wrap.append(meta, pre);
  return wrap;
}

function buildStages(entry: EntryView): HTMLElement {
  const wrap = el('div', 'stages');
  for (const phase of entry.phases) {
    const row = el('div', `stage stage-${phase.tone}`);
    row.append(el('span', 'stage-dot'), el('span', 'stage-label', phase.label), el('span', 'stage-detail', phase.detail));
    wrap.append(row);
  }
  if (entry.warnings.length > 0) {
    const box = el('div', 'warnings');
    box.append(el('p', 'warnings-title', `${entry.warnings.length} ${entry.warnings.length === 1 ? 'warning' : 'warnings'}`));
    const ul = el('ul');
    for (const w of entry.warnings) ul.append(el('li', '', w));
    box.append(ul);
    wrap.append(box);
  }
  return wrap;
}

// -- segmented control ---------------------------------------------------------------

function segmented(jobId: string, panes: Record<Tab, HTMLElement>): HTMLElement {
  const wrap = el('div', 'seg-wrap');
  const seg = el('div', 'seg');
  seg.setAttribute('role', 'tablist');
  const thumb = el('span', 'seg-thumb');
  seg.append(thumb);
  const labels: [Tab, string][] = [
    ['tokens', 'Tokens'],
    ['md', 'File'],
    ['stages', 'Stages'],
  ];
  const current = tabById.get(jobId) ?? 'tokens';
  const stage = el('div', 'seg-stage');
  const buttons: HTMLButtonElement[] = [];
  const select = (tab: Tab, animate: boolean): void => {
    tabById.set(jobId, tab);
    const index = labels.findIndex(([t]) => t === tab);
    seg.style.setProperty('--i', String(index));
    for (const [i, b] of buttons.entries()) b.setAttribute('aria-selected', String(i === index));
    stage.replaceChildren(panes[tab]);
    if (animate) {
      panes[tab].classList.remove('pane-in');
      void panes[tab].offsetWidth;
      panes[tab].classList.add('pane-in');
    }
  };
  for (const [tab, label] of labels) {
    const b = el('button', 'seg-btn', label);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => select(tab, true));
    buttons.push(b);
    seg.append(b);
  }
  select(current, false);
  wrap.append(seg, stage);
  return wrap;
}

// -- cards -----------------------------------------------------------------------------

async function buildActions(job: CaptureJob): Promise<HTMLElement> {
  const wrap = el('div', 'detail-actions');
  if (job.markdown !== null) {
    const md = job.markdown;
    const s = await loadSettings();
    const name = job.mdFileName ?? 'peel-it-capture.md';
    wrap.append(
      copyBar({
        short: async () => compactMagicMd(md),
        full: async () => md,
        fileName: (len) => (len === 'short' ? name.replace(/\.md$/, '-short.md') : name),
        site: hostnameOf(job.evidence.captureFacts.url),
        defaultLength: s.mdLength === 'full' ? 'full' : 'short',
        hint: { short: 'evidence + short rules', full: 'evidence + full method' },
      }),
    );
  }
  const files = el('div', 'actions');
  files.append(iconButton(ICON.json, 'Copy evidence JSON', (b) => void copyText(b, JSON.stringify(job.evidence, null, 2))));
  files.append(
    iconButton(ICON.pack, 'Download evidence pack (JSON + screenshot)', (b) => {
      void downloadEvidencePack(job).then(
        () => confirm(b, true),
        () => confirm(b, false),
      );
    }),
  );
  files.append(el('span', 'fine-print', 'Evidence JSON and the screenshot, for sandbox tools.'));
  wrap.append(moreFiles(files));
  return wrap;
}

function buildDeep(job: CaptureJob): HTMLElement | null {
  if (job.evidence.deepWatch) return null;
  if (watchingJobId !== null) return null; // the banner owns Stop
  const row = el('button', 'deep');
  row.type = 'button';
  row.innerHTML = `${ICON.eye}<span class="deep-text"><b>Deep Watch</b><span>Reload the page and record the calls this component makes while you use it.</span></span>`;
  row.addEventListener('click', () => {
    row.classList.add('is-busy');
    const label = row.querySelector('.deep-text span');
    if (label) label.textContent = 'Arming and reloading the page…';
    void sendDeep({ type: 'peel:deep-start', jobId: job.id }).then((res) => {
      if (!res.ok && label) {
        row.classList.remove('is-busy');
        label.textContent = res.error ?? 'Could not start.';
      }
    });
  });
  return row;
}

function titleCase(profile: string): string {
  const lower = profile.toLowerCase().replace('-', ' ');
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** The detail page body for one capture (opened from the feed). */
async function captureDetail(entry: EntryView): Promise<HTMLElement> {
  const record = recordsById.get(entry.id);
  const job = record !== undefined && !isCaptureStub(record) ? record : null;
  const body = el('div', 'detail detail-capture');
  if (entry.notePreview !== null) body.append(el('p', 'detail-note', `“${entry.notePreview}”`));
  if (entry.errorLine !== null) body.append(el('p', 'card-error', entry.errorLine));
  if (job === null) {
    body.append(buildStages(entry));
    return body;
  }
  if (job.screenshotDataUrl) {
    const shot = el('figure', 'shot');
    const img = el('img');
    img.src = job.screenshotDataUrl;
    img.alt = 'Screenshot of the captured region';
    shot.append(img);
    body.append(shot);
  }
  body.append(await buildActions(job));
  const deep = buildDeep(job);
  if (deep) body.append(deep);
  body.append(
    segmented(job.id, {
      tokens: buildTokens(job, buildInsights(job.evidence)),
      md: buildMd(job),
      stages: buildStages(entry),
    }),
  );
  return body;
}

function captureLine(entry: EntryView, job: CaptureJob | null): string {
  if (entry.state === 'capturing') return 'Writing your file…';
  if (entry.state === 'failed' || entry.state === 'interrupted') return entry.errorLine ?? entry.chipText;
  const parts: string[] = [];
  if (job?.markdown) parts.push(`Component file · ${approxTokens(job.markdown)}`);
  else parts.push('Evidence saved');
  if (job !== null && job.evidence.intentProfile !== 'DEFAULT') parts.push(titleCase(job.evidence.intentProfile));
  if (job?.evidence.deepWatch) parts.push('Deep Watch');
  if (entry.state === 'partial') parts.push('partial');
  return parts.join(' · ');
}

async function removeCapture(id: string): Promise<void> {
  const got = await chrome.storage.session.get(JOBS_INDEX_KEY);
  const ids = Array.isArray(got[JOBS_INDEX_KEY]) ? (got[JOBS_INDEX_KEY] as string[]) : [];
  await chrome.storage.session.set({ [JOBS_INDEX_KEY]: ids.filter((x) => x !== id) });
  await chrome.storage.session.remove(jobStorageKey(id));
}

async function captureEntries(): Promise<FeedEntry[]> {
  const records = await loadRecords();
  recordsById = new Map(records.map((r) => [r.id, r]));
  void maybeCopy(records);
  watchBanner.hidden = watchingJobId === null;
  const now = Date.now();
  return records.map((record) => {
    const entry = recordToEntry(record, now);
    const job = !isCaptureStub(record) ? (record as CaptureJob) : null;
    const state = entry.state === 'capturing' ? 'working' : entry.state === 'interrupted' ? 'failed' : entry.state;
    const item: FeedEntry = {
      key: `capture:${entry.id}`,
      kind: 'capture',
      site: entry.host || 'this page',
      title: entry.title,
      line: captureLine(entry, job),
      at: entry.sortKey || now,
      state,
      thumb: job?.screenshotDataUrl ? { img: job.screenshotDataUrl } : {},
      sig: `${entry.state}|${job?.markdown?.length ?? 0}|${job?.evidence.deepWatch ? 1 : 0}|${watchingJobId ?? ''}`,
      copy: job?.markdown ? async () => copyForAi(job) : null,
      copyLabel: 'Copy for AI',
      detail: () => captureDetail(recordToEntry(recordsById.get(entry.id) ?? record, Date.now())),
      remove: () => removeCapture(entry.id),
    };
    return item;
  });
}

/** What the row's Copy puts on the clipboard (Settings > Files decides the length). */
async function copyForAi(job: CaptureJob): Promise<string> {
  const md = job.markdown as string;
  const s = await loadSettings();
  return s.mdLength === 'short' ? compactMagicMd(md) : md;
}

// v1.0: copy a finished capture to the clipboard when Settings ask for it.
const copiedIds = new Set<string>();
let copyPrimed = false;
async function maybeCopy(records: StoredJobRecord[]): Promise<void> {
  const ready = records.filter((r): r is CaptureJob & StoredJobRecord => !isCaptureStub(r) && typeof (r as CaptureJob).markdown === 'string');
  if (!copyPrimed) {
    for (const r of ready) copiedIds.add(r.id);
    copyPrimed = true;
    return;
  }
  const fresh = ready.filter((r) => !copiedIds.has(r.id));
  for (const r of fresh) copiedIds.add(r.id);
  const last = fresh[fresh.length - 1];
  if (!last) return;
  const s = await loadSettings();
  if (s.copyOnDone === 'off') return;
  const md = (last as CaptureJob).markdown as string;
  const text = s.copyOnDone === 'prompt' ? `Here is a Peel It capture of a component from a live website. Read it fully, then rebuild it exactly, matching the measured Visual Spec values.\n\n${md}` : md;
  await navigator.clipboard.writeText(text).catch(() => undefined);
}

watchStop.addEventListener('click', () => {
  if (watchingJobId === null) return;
  watchStop.disabled = true;
  watchStop.textContent = 'Stopping…';
  void sendDeep({ type: 'peel:deep-stop', jobId: watchingJobId }).then((res) => {
    watchStop.disabled = false;
    watchStop.textContent = res.ok ? 'Stop' : (res.error ?? 'Stop failed');
  });
});

registerSource({
  kind: 'capture',
  load: captureEntries,
  watch: (onChange) => {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'session') return;
      if (Object.keys(changes).some((key) => key === JOBS_INDEX_KEY || key.startsWith('peel:job:') || key.startsWith('peel:deep-arm:'))) onChange();
    });
  },
});
registerNetSource();
registerDesignSource();
void initDock();
void initFeed();
