import {
  isCaptureStub,
  type CaptureJob,
  type CaptureStub,
  type DomDigestNode,
  type StoredJobRecord,
} from '../shared/evidence';

/**
 * Panel view derivation (Step 4). Pure and deterministic: a stored
 * job record in, display data out. The panel (main.ts) is thin DOM
 * wiring over this module; everything the user reads is computed
 * here from the record's REAL contents - element counts from the
 * digest, bundle and recipe counts from the recipe report, warnings
 * verbatim. Nothing claims a stage ran when its data is absent: a
 * missing stage renders a plain "did not run / not captured" row.
 */

export type EntryState =
  | 'capturing'
  | 'interrupted'
  | 'ready'
  | 'partial'
  | 'failed';

export type ChipTone = 'working' | 'ready' | 'partial' | 'failed' | 'muted';

export type PhaseTone = 'ok' | 'muted' | 'warn';

export interface PhaseRow {
  label: string;
  detail: string;
  tone: PhaseTone;
}

export interface EntryView {
  id: string;
  state: EntryState;
  /** Component (or page title) plus host, e.g. "form#nav-search on amazon.in". */
  label: string;
  /** v0.8: the label's two halves, for the panel's title and meta lines. */
  title: string;
  host: string;
  /** The note, trimmed and shortened for one line; null when none. */
  notePreview: string | null;
  /** Local capture time, "HH:MM". */
  timeLabel: string;
  /** Epoch milliseconds the entry sorts by (newest first). */
  sortKey: number;
  chipText: string;
  chipTone: ChipTone;
  expandable: boolean;
  phases: PhaseRow[];
  /** The job's warnings, verbatim (empty for clean captures and stubs). */
  warnings: string[];
  /** For failed attempts: the error line, shown honestly. */
  errorLine: string | null;
  hasMarkdown: boolean;
  hasEvidence: boolean;
}

export interface PanelView {
  /** True while any capture is in progress: show the single line. */
  writing: boolean;
  /** Finished (and failed / interrupted) entries, newest first. */
  entries: EntryView[];
}

/**
 * A capturing stub older than this never finished: the pipeline
 * reports every failure it can, so a stub that stays 'capturing'
 * means the tab closed mid-capture or the worker stopped answering
 * before it could record the outcome. Two minutes is generous for a
 * pipeline whose slowest stage has an 8-second fetch timeout; the
 * panel labels anything older Interrupted rather than showing a
 * writing line forever.
 */
export const CAPTURING_STALE_MS = 2 * 60 * 1000;

const NOTE_PREVIEW_MAX = 90;

// -- Small deterministic formatters -----------------------------------

export function hostnameOf(url: string): string {
  try {
    const host = new URL(url).hostname;
    return host.startsWith('www.') ? host.slice('www.'.length) : host;
  } catch {
    return url;
  }
}

export function formatTimeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** "1 bundle" / "7 bundles": the counts are real, so the words agree. */
function counted(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

function notePreviewOf(note: string): string | null {
  const trimmed = note.trim();
  if (trimmed === '') return null;
  if (trimmed.length <= NOTE_PREVIEW_MAX) return trimmed;
  return `${trimmed.slice(0, NOTE_PREVIEW_MAX).trimEnd()}…`;
}

function epochOf(iso: string): number {
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

// -- Labels -------------------------------------------------------------

function rootLabel(root: DomDigestNode): string {
  if (root.tag === 'region') return `Region of ${counted(root.children.length + root.truncatedChildren, 'block', 'blocks')}`;
  return root.id !== null && root.id !== '' ? `${root.tag}#${root.id}` : root.tag;
}

/** The dragged component, as the capture recorded it (null if unknown). */
function componentOf(job: CaptureJob): string | null {
  const { selection } = job.evidence.captureFacts;
  if (selection.elementLabel !== null && selection.elementLabel !== '') {
    return selection.elementLabel;
  }
  const root = job.evidence.domDigest.root;
  return root !== null ? rootLabel(root) : null;
}

function jobLabel(job: CaptureJob): string {
  const facts = job.evidence.captureFacts;
  const component = componentOf(job);
  if (component !== null) return `${component} on ${hostnameOf(facts.url)}`;
  return facts.title !== '' ? facts.title : hostnameOf(facts.url);
}

function stubLabel(stub: CaptureStub): string {
  if (stub.title !== '') return stub.title;
  return stub.url !== '' ? hostnameOf(stub.url) : 'Untitled page';
}

// -- Phase rows for a finished job --------------------------------------

function jobPhases(job: CaptureJob): PhaseRow[] {
  const evidence = job.evidence;
  const facts = evidence.captureFacts;
  const rows: PhaseRow[] = [];

  const rect = facts.selection.rect;
  rows.push(
    job.screenshotDataUrl !== null
      ? {
          label: 'Screenshot',
          detail: `Captured: ${Math.round(rect.width)} x ${Math.round(rect.height)} px region`,
          tone: 'ok',
        }
      : {
          label: 'Screenshot',
          detail: 'Not captured for this job',
          tone: 'warn',
        },
  );

  const measured = evidence.domDigest.elementCount;
  const specWritten = evidence.visualSpec.trim() !== '';
  rows.push({
    label: 'Measurements',
    // v0.7.0: this count is the digest's subtree, not the measurement
    // pass (the Visual Spec states its own count); say what it is.
    detail: `Visual Spec ${specWritten ? 'written' : 'is empty'}; ${counted(measured, 'element', 'elements')} in the captured DOM`,
    tone: measured > 0 && specWritten ? 'ok' : 'warn',
  });

  const root = evidence.domDigest.root;
  rows.push(
    root !== null
      ? {
          label: 'DOM digest',
          detail: `${rootLabel(root)} with ${counted(measured, 'element', 'elements')} in its subtree`,
          tone: 'ok',
        }
      : {
          label: 'DOM digest',
          detail: 'No DOM root could be isolated for this region',
          tone: 'warn',
        },
  );

  const inventory = evidence.scriptInventory;
  rows.push({
    label: 'Scripts',
    detail: `${counted(inventory.resources.length, 'external resource', 'external resources')}, ${counted(inventory.inlineScriptCount, 'inline script', 'inline scripts')}`,
    tone: 'ok',
  });

  const network = evidence.networkSummary;
  rows.push({
    label: 'Network',
    detail: `${counted(network.totalRequestsSeen, 'request', 'requests')} seen, ${counted(network.apiOrigins.length, 'API origin', 'API origins')}`,
    tone: 'ok',
  });

  const hints = evidence.storageHints;
  const keyCount =
    hints.localStorageKeys.length + hints.sessionStorageKeys.length;
  const markerText =
    hints.detectedMarkers.length > 0
      ? `; markers: ${hints.detectedMarkers.join(', ')}`
      : '';
  rows.push({
    label: 'Storage hints',
    detail: `${counted(keyCount, 'key name', 'key names')} recorded, values never read${markerText}`,
    tone: 'ok',
  });

  const report = evidence.recipeReport;
  if (report === null) {
    rows.push({
      label: 'Bundles and recipes',
      detail: 'The recipe pass did not run for this capture',
      tone: 'warn',
    });
  } else {
    const found = report.results.filter((r) => r.status === 'found').length;
    const failedText =
      report.failedFiles.length > 0
        ? `; ${counted(report.failedFiles.length, 'bundle', 'bundles')} could not be fetched`
        : '';
    rows.push({
      label: 'Bundles and recipes',
      detail:
        `${counted(report.filesFetched.length, 'bundle', 'bundles')} searched ` +
        `(${formatBytes(report.totalBytesSearched)}); ${found} of ` +
        `${report.results.length} recipes found${failedText}`,
      tone: report.failedFiles.length > 0 ? 'warn' : 'ok',
    });
  }

  if (job.evidence.deepWatch) {
    const watch = job.evidence.deepWatch;
    rows.push({
      label: 'Deep Watch',
      detail: `${watch.totals.allCalls} calls observed, ${watch.totals.relevantCalls} matched to this component; sections 2.9 and 2.10 are in the file`,
      tone: 'ok',
    });
  }

  rows.push(
    job.markdown !== null && job.mdFileName !== null
      ? { label: 'Component file', detail: `${job.mdFileName} written`, tone: 'ok' }
      : {
          label: 'Component file',
          detail: 'Not generated; the evidence was saved without the file',
          tone: 'warn',
        },
  );

  return rows;
}

// -- Record -> entry ------------------------------------------------------

function jobToEntry(job: CaptureJob): EntryView {
  const evidence = job.evidence;
  // A stitched screenshot is a note about how the image was made, not
  // missing evidence, so it does not make a capture partial.
  const realWarnings = evidence.warnings.filter((w) => !w.startsWith('Tall selection ('));
  const partial = realWarnings.length > 0 || job.markdown === null;
  return {
    id: job.id,
    state: partial ? 'partial' : 'ready',
    label: jobLabel(job),
    title: componentOf(job) ?? (evidence.captureFacts.title !== '' ? evidence.captureFacts.title : hostnameOf(evidence.captureFacts.url)),
    host: hostnameOf(evidence.captureFacts.url),
    notePreview: notePreviewOf(evidence.note),
    timeLabel: formatTimeLabel(evidence.captureFacts.capturedAt),
    sortKey: epochOf(evidence.captureFacts.capturedAt),
    chipText: partial ? 'Partial' : 'Ready',
    chipTone: partial ? 'partial' : 'ready',
    expandable: true,
    phases: jobPhases(job),
    warnings: [...evidence.warnings],
    errorLine: null,
    hasMarkdown: job.markdown !== null,
    hasEvidence: true,
  };
}

function stubToEntry(stub: CaptureStub, nowMs: number): EntryView {
  const startedMs = epochOf(stub.startedAt);
  const base = {
    id: stub.id,
    label: stubLabel(stub),
    title: stubLabel(stub),
    host: stub.url !== '' ? hostnameOf(stub.url) : '',
    notePreview: notePreviewOf(stub.note),
    timeLabel: formatTimeLabel(stub.startedAt),
    sortKey: startedMs,
    hasMarkdown: false,
    hasEvidence: false,
    warnings: [] as string[],
  };
  if (stub.status === 'failed') {
    const error = stub.error ?? 'The capture failed before the file was written.';
    return {
      ...base,
      state: 'failed',
      chipText: 'Failed',
      chipTone: 'failed',
      expandable: true,
      phases: [{ label: 'Capture', detail: error, tone: 'warn' }],
      errorLine: error,
    };
  }
  if (nowMs - startedMs > CAPTURING_STALE_MS) {
    return {
      ...base,
      state: 'interrupted',
      chipText: 'Interrupted',
      chipTone: 'muted',
      expandable: true,
      phases: [
        {
          label: 'Capture',
          detail:
            'This capture never finished. The tab may have closed ' +
            'before the file was written.',
          tone: 'warn',
        },
      ],
      errorLine: null,
    };
  }
  return {
    ...base,
    state: 'capturing',
    chipText: 'Writing',
    chipTone: 'working',
    expandable: false,
    phases: [],
    errorLine: null,
  };
}

/** One stored record -> one entry view. `nowMs` decides staleness. */
export function recordToEntry(record: StoredJobRecord, nowMs: number): EntryView {
  return isCaptureStub(record) ? stubToEntry(record, nowMs) : jobToEntry(record);
}

/**
 * The whole panel from the stored records: the writing flag (any
 * capture in progress) plus the history entries, newest first.
 * In-progress captures are not history entries yet - they are the
 * single line, and only settle into the list when they finish.
 */
export function buildPanelView(
  records: StoredJobRecord[],
  nowMs: number,
): PanelView {
  const views = records.map((record) => recordToEntry(record, nowMs));
  return {
    writing: views.some((view) => view.state === 'capturing'),
    entries: views
      .filter((view) => view.state !== 'capturing')
      .sort((a, b) => b.sortKey - a.sortKey),
  };
}

/** Runtime shape guard for values read out of session storage. */
export function isStoredJobRecord(value: unknown): value is StoredJobRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as { id?: unknown; kind?: unknown; evidence?: unknown };
  if (typeof record.id !== 'string') return false;
  if (record.kind === 'stub') return true;
  return typeof record.evidence === 'object' && record.evidence !== null;
}
