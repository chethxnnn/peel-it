import '../design/tokens.css';
import './panel.css';
import {
  JOBS_INDEX_KEY,
  isCaptureStub,
  jobStorageKey,
  type CaptureJob,
  type StoredJobRecord,
} from '../shared/evidence';
import {
  buildPanelView,
  isStoredJobRecord,
  type EntryView,
} from './job-view';

/**
 * Side panel wiring (Step 4). All display decisions live in the pure
 * job-view module; this file only reads session storage, renders,
 * and handles clicks. Data flow is push, not poll: the panel renders
 * on load and again whenever chrome.storage.onChanged reports a job
 * key change in the session area (stub written at Go, job stored at
 * save, stub marked failed).
 *
 * History is session-only by construction: this file reads and
 * listens to chrome.storage.session exclusively. Nothing here ever
 * touches storage.local or storage.sync, so closing Chrome clears
 * the history with no cleanup code anywhere.
 */

const statusElRaw = document.querySelector<HTMLElement>('.panel-status');
const listElRaw = document.querySelector<HTMLUListElement>('.history-list');
const emptyElRaw = document.querySelector<HTMLElement>('.panel-caption');

if (statusElRaw === null || listElRaw === null || emptyElRaw === null) {
  throw new Error('Peel It panel: expected elements are missing.');
}

const statusEl: HTMLElement = statusElRaw;
const listEl: HTMLUListElement = listElRaw;
const emptyEl: HTMLElement = emptyElRaw;

/** Full records by id, for the copy/download actions. */
let recordsById = new Map<string, StoredJobRecord>();

/** Job id of the currently running Deep Watch, if any (panel state
 * is derived from the arm records in session storage on each load). */
let watchingJobId: string | null = null;

async function refreshWatchState(): Promise<void> {
  const all = await chrome.storage.session.get(null);
  watchingJobId = null;
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith('peel:deep-arm:')) {
      watchingJobId = (value as { jobId?: string }).jobId ?? null;
    }
  }
}

async function sendDeep(message: { type: string; jobId: string }): Promise<{ ok: boolean; error: string | null }> {
  try {
    const response: unknown = await chrome.runtime.sendMessage(message);
    if (typeof response === 'object' && response !== null && typeof (response as { ok?: unknown }).ok === 'boolean') {
      return response as { ok: boolean; error: string | null };
    }
    return { ok: false, error: 'The extension did not answer.' };
  } catch {
    return { ok: false, error: 'The extension did not answer.' };
  }
}
/** Entry ids the user has expanded; expansion survives re-renders. */
const expandedIds = new Set<string>();

async function loadRecords(): Promise<StoredJobRecord[]> {
  const indexStored = await chrome.storage.session.get(JOBS_INDEX_KEY);
  const rawIndex: unknown = indexStored[JOBS_INDEX_KEY];
  const ids = Array.isArray(rawIndex)
    ? rawIndex.filter((v): v is string => typeof v === 'string')
    : [];
  if (ids.length === 0) return [];
  const keys = ids.map(jobStorageKey);
  const stored = await chrome.storage.session.get(keys);
  await refreshWatchState();
  const records: StoredJobRecord[] = [];
  for (const id of ids) {
    const value: unknown = stored[jobStorageKey(id)];
    if (isStoredJobRecord(value)) records.push(value);
  }
  return records;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function flashButton(button: HTMLButtonElement, text: string): void {
  const original = button.textContent ?? '';
  button.textContent = text;
  button.disabled = true;
  window.setTimeout(() => {
    button.textContent = original;
    button.disabled = false;
  }, 1200);
}

async function copyText(button: HTMLButtonElement, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    flashButton(button, 'Copied');
  } catch {
    flashButton(button, 'Copy failed');
  }
}

/** The Evidence Pack, on demand: evidence JSON plus the screenshot
 * crop, named with the capture stamp, exactly as the worker used to
 * auto-download them before the one-file-per-peel rule. */
async function downloadEvidencePack(job: CaptureJob): Promise<void> {
  const stamp = job.evidence.captureFacts.capturedAt.replace(/[:.]/g, '-');
  const blob = new Blob([JSON.stringify(job.evidence, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({
      url,
      filename: `peel-evidence-${stamp}.json`,
      saveAs: false,
    });
    if (job.screenshotDataUrl !== null) {
      await chrome.downloads.download({
        url: job.screenshotDataUrl,
        filename: `peel-screenshot-${stamp}.png`,
        saveAs: false,
      });
    }
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

async function downloadMarkdown(job: CaptureJob): Promise<void> {
  if (job.markdown === null) return;
  const blob = new Blob([job.markdown], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({
      url,
      filename: job.mdFileName ?? 'peel-it-capture.md',
      saveAs: false,
    });
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

function buildActions(entry: EntryView): HTMLElement | null {
  const record = recordsById.get(entry.id);
  if (record === undefined || isCaptureStub(record)) return null;
  const job: CaptureJob = record;
  const actions = el('div', 'entry-actions');

  if (job.markdown !== null) {
    const copyMd = el('button', 'action-button', 'Copy MD');
    copyMd.type = 'button';
    copyMd.addEventListener('click', () => {
      void copyText(copyMd, job.markdown as string);
    });
    actions.append(copyMd);

    const download = el('button', 'action-button', 'Download MD again');
    download.type = 'button';
    download.addEventListener('click', () => {
      void downloadMarkdown(job);
    });
    actions.append(download);
  }

  const copyEvidence = el('button', 'action-button', 'Copy evidence JSON');
  copyEvidence.type = 'button';
  copyEvidence.addEventListener('click', () => {
    void copyText(copyEvidence, JSON.stringify(job.evidence, null, 2));
  });
  actions.append(copyEvidence);

  const downloadPack = el('button', 'action-button', 'Download evidence pack');
  downloadPack.type = 'button';
  downloadPack.addEventListener('click', () => {
    void downloadEvidencePack(job);
  });
  actions.append(downloadPack);

  // Deep Watch (Phase 2): a second, live pass over this capture's
  // component. Hidden once a watch has been merged into the job.
  if (!job.evidence.deepWatch) {
    if (watchingJobId === job.id) {
      const stop = el('button', 'action-button', 'Stop deep watch');
      stop.type = 'button';
      stop.addEventListener('click', () => {
        stop.textContent = 'Stopping...';
        void sendDeep({ type: 'peel:deep-stop', jobId: job.id }).then((res) => {
          if (!res.ok) stop.textContent = res.error ?? 'Stop failed';
        });
      });
      actions.append(stop);
    } else if (watchingJobId === null) {
      const start = el('button', 'action-button', 'Deep watch');
      start.type = 'button';
      start.addEventListener('click', () => {
        start.textContent = 'Arming + reloading the page...';
        void sendDeep({ type: 'peel:deep-start', jobId: job.id }).then((res) => {
          if (!res.ok) {
            start.textContent = res.error ?? 'Could not start';
          }
        });
      });
      actions.append(start);
    }
  }

  return actions;
}

function buildEntry(entry: EntryView): HTMLLIElement {
  const item = el('li', 'entry');
  item.dataset.state = entry.state;

  const head = el('button', 'entry-head');
  head.type = 'button';
  const expanded = expandedIds.has(entry.id);
  head.setAttribute('aria-expanded', String(expanded));

  const main = el('span', 'entry-main');
  main.append(el('span', 'entry-label', entry.label));
  if (entry.notePreview !== null) {
    main.append(el('span', 'entry-note', entry.notePreview));
  }
  head.append(main);

  const side = el('span', 'entry-side');
  side.append(el('span', 'entry-time', entry.timeLabel));
  const chip = el('span', `chip chip-${entry.chipTone}`, entry.chipText);
  side.append(chip);
  const chevron = el('span', 'entry-chevron');
  chevron.setAttribute('aria-hidden', 'true');
  side.append(chevron);
  head.append(side);
  item.append(head);

  if (entry.errorLine !== null) {
    item.append(el('p', 'entry-error', entry.errorLine));
  }

  const body = el('div', 'entry-body');
  body.hidden = !expanded;

  const phases = el('div', 'phase-rows');
  for (const phase of entry.phases) {
    const row = el('div', `phase phase-${phase.tone}`);
    row.append(el('span', 'phase-label', phase.label));
    row.append(el('span', 'phase-detail', phase.detail));
    phases.append(row);
  }
  body.append(phases);

  if (entry.warnings.length > 0) {
    const warnings = el('div', 'entry-warnings');
    warnings.append(el('p', 'warnings-title', 'Warnings'));
    const list = el('ul', 'warnings-list');
    for (const warning of entry.warnings) {
      list.append(el('li', 'warning-item', warning));
    }
    warnings.append(list);
    body.append(warnings);
  }

  const actions = buildActions(entry);
  if (actions !== null) body.append(actions);
  item.append(body);

  head.addEventListener('click', () => {
    const nowExpanded = body.hidden;
    body.hidden = !nowExpanded;
    head.setAttribute('aria-expanded', String(nowExpanded));
    if (nowExpanded) {
      expandedIds.add(entry.id);
    } else {
      expandedIds.delete(entry.id);
    }
  });

  return item;
}

async function refresh(): Promise<void> {
  const records = await loadRecords();
  recordsById = new Map(records.map((record) => [record.id, record]));
  const view = buildPanelView(records, Date.now());

  // The user's shape: one single line while writing, nothing more.
  statusEl.hidden = !view.writing;

  listEl.replaceChildren(...view.entries.map(buildEntry));
  emptyEl.hidden = view.entries.length > 0;
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'session') return;
  const touched = Object.keys(changes).some(
    (key) => key === JOBS_INDEX_KEY || key.startsWith('peel:job:'),
  );
  if (touched) void refresh();
});

void refresh();
