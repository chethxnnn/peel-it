import type { Rect } from '../content/geometry';

/**
 * The Evidence object: everything one Peel It capture knows about a
 * dragged region, assembled at Go time. Its shape maps 1:1 onto the
 * slots of the Magic MD format (Peel-It-MagicMD-FINAL.md):
 *
 *   note + intentProfile + selection   -> section 1 (the capture)
 *   captureFacts                       -> section 2.1
 *   visualSpec                         -> section 2.2 (plain text)
 *   domDigest                          -> section 2.3
 *   styleSummary                       -> section 2.4
 *   scriptInventory                    -> section 2.5
 *   networkSummary                     -> section 2.6
 *   storageHints                       -> section 2.7
 *   recipeReport                       -> section 2.8
 *
 * The screenshot crop deliberately does NOT live here: it travels
 * beside the evidence inside a CaptureJob as a data URL.
 */

export type IntentProfile =
  | 'DEFAULT'
  | 'FUNCTIONALITY'
  | 'UI-DESIGN'
  | 'BUILD'
  | 'DEBUG'
  | 'DATA'
  | 'LEARN';

export type SelectionKind = 'region' | 'element';

/** Section 2.1 - facts about the moment of capture. */
export interface CaptureFacts {
  url: string;
  title: string;
  /** ISO 8601 timestamp of the Go click. */
  capturedAt: string;
  /** document.documentElement.lang, or null when the page declares none. */
  language: string | null;
  viewport: { width: number; height: number };
  devicePixelRatio: number;
  selection: {
    kind: SelectionKind;
    rect: Rect;
    /** Element captures only: the picked element's tag and label. */
    elementTag: string | null;
    elementLabel: string | null;
  };
}

/** Section 2.3 - one node of the pruned DOM digest tree. */
export interface DomDigestNode {
  tag: string;
  id: string | null;
  classes: string[];
  /** The element's own direct visible text, trimmed (may be ''). */
  text: string;
  children: DomDigestNode[];
  /** How many children were cut by the digest caps (0 when none). */
  truncatedChildren: number;
}

export interface DomDigest {
  root: DomDigestNode | null;
  /** The tree rendered as indented plain text, ready for the MD slot. */
  rendered: string;
  /** Elements in the root subtree before pruning caps were applied. */
  elementCount: number;
}

/** Section 2.4 - aggregated style tokens over the measured region. */
export interface StyleSummary {
  fonts: {
    family: string;
    sizesPx: number[];
    weights: number[];
    elementCount: number;
  }[];
  /** Colour strings exactly as computed, most used first. */
  palette: { color: string; elementCount: number }[];
  /** Distinct padding/margin values seen, ascending, in px. */
  spacingScalePx: number[];
  /** Distinct border-radius values seen, as written by computed style. */
  radii: string[];
  /** Distinct non-empty box-shadow values seen (capped). */
  shadows: string[];
}

/** Section 2.5 - scripts and stylesheets the page loaded. */
export interface ScriptResource {
  url: string;
  kind: 'script' | 'stylesheet';
  /** transferSize from resource timing, or null when unavailable. */
  transferSizeBytes: number | null;
}

export interface ScriptInventory {
  resources: ScriptResource[];
  inlineScriptCount: number;
  /** Short fingerprints (hash + length) of the first few inline scripts. */
  inlineFingerprints: string[];
}

/** Section 2.6 - what resource timing can see. See the note field. */
export interface NetworkEntry {
  origin: string;
  /** Path only: query strings are stripped before they can leak data. */
  path: string;
  initiatorType: string;
  durationMs: number;
  transferSizeBytes: number | null;
}

export interface NetworkSummary {
  entries: NetworkEntry[];
  totalRequestsSeen: number;
  /** Non-page origins, plus the page origin when /api/ paths appear. */
  apiOrigins: string[];
  /** Honest scope note, carried into the MD so nobody over-reads this. */
  note: string;
}

/** Section 2.7 - names and markers only. Values are never read. */
export interface StorageHints {
  localStorageKeys: string[];
  sessionStorageKeys: string[];
  /** DOM-observable framework markers, e.g. a __NEXT_DATA__ script tag. */
  detectedMarkers: string[];
}

/** Section 2.8 - one recipe row (REA-5 tables, run at capture time). */
export interface RecipeResult {
  recipeId: string;
  label: string;
  /** 1, 2 or 3 for the REA-5 tables, or the simulation probe group. */
  table: 1 | 2 | 3 | 'simulation';
  status: 'found' | 'not-found';
  /** Basename of the file the marker was found in (null if not found). */
  file: string | null;
  /** Redacted excerpt around the hit, max 200 chars (null if not found). */
  excerpt: string | null;
  /** For not-found rows: the boundary of the search that missed. */
  boundary: { filesSearched: number; bytesSearched: number } | null;
}

export interface FetchedFile {
  url: string;
  /** Basename used in recipe rows. */
  file: string;
  bytes: number;
}

export interface FailedFile {
  url: string;
  reason: string;
}

export interface RecipeReport {
  results: RecipeResult[];
  /** Absolute https origins extracted from bundle text. */
  apiOrigins: string[];
  filesFetched: FetchedFile[];
  failedFiles: FailedFile[];
  totalBytesSearched: number;
}

/** The complete evidence for one capture (sections 1 + 2 of the MD). */
export interface Evidence {
  format: 'peel-evidence';
  formatVersion: 1;
  jobId: string;
  /** Section 1.1 - the user's note, verbatim ('' when none was typed). */
  note: string;
  /** Section 1.2 - exactly one intent profile. */
  intentProfile: IntentProfile;
  captureFacts: CaptureFacts;
  /** Section 2.2 - the Visual Spec, as plain text. */
  visualSpec: string;
  domDigest: DomDigest;
  styleSummary: StyleSummary;
  scriptInventory: ScriptInventory;
  networkSummary: NetworkSummary;
  storageHints: StorageHints;
  /** Null only when the recipe pass never ran (its warning says why). */
  recipeReport: RecipeReport | null;
  /** Honest account of everything that degraded during this capture. */
  warnings: string[];
}

/**
 * One finished capture job: the evidence plus the screenshot crop,
 * stored in chrome.storage.session (session-only history rule). The
 * content script creates the job with the markdown fields null; the
 * service worker generates the Magic MD at save time (Step 3) and
 * stores the result here, so the side panel (Step 4) can offer the
 * file and a copy action without regenerating it.
 */
export interface CaptureJob {
  id: string;
  evidence: Evidence;
  screenshotDataUrl: string | null;
  /** The generated Magic MD text (null until the worker generates it). */
  markdown: string | null;
  /** The generated Magic MD file name (null when generation failed). */
  mdFileName: string | null;
}

// -- Session storage layout (chrome.storage.session only) -------------

/** Index of job ids, in start order. */
export const JOBS_INDEX_KEY = 'peel:jobs';

/** Storage key of one job record (a CaptureStub or a CaptureJob). */
export function jobStorageKey(id: string): string {
  return `peel:job:${id}`;
}

/**
 * The lightweight record written the moment a capture starts (Go is
 * pressed), so the side panel can show its single "Writing your MD
 * file..." line immediately. When the capture finishes, the worker
 * replaces the stub with the full CaptureJob under the same key; when
 * the save fails, the stub is rewritten with status 'failed' and the
 * error, so the panel lists the attempt honestly instead of losing it.
 *
 * A stub still in 'capturing' state long after it started means the
 * capture never finished (the tab closed mid-pipeline, or the worker
 * stopped answering); the panel derives that stale case from
 * startedAt and labels it Interrupted - see sidepanel/job-view.ts.
 */
export interface CaptureStub {
  kind: 'stub';
  id: string;
  status: 'capturing' | 'failed';
  /** ISO 8601 timestamp of the Go click. */
  startedAt: string;
  url: string;
  title: string;
  /** The user's note, verbatim ('' when none was typed). */
  note: string;
  /** For status 'failed': what went wrong, in plain words. */
  error: string | null;
}

/** Anything that can sit under a job storage key. */
export type StoredJobRecord = CaptureJob | CaptureStub;

export function isCaptureStub(record: StoredJobRecord): record is CaptureStub {
  return (record as CaptureStub).kind === 'stub';
}
