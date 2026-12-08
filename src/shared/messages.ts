import type { CaptureJob, RecipeReport } from './evidence';

/**
 * Message contract between content scripts, the background service
 * worker and the side panel.
 *
 *   peel:toggle            worker -> content   show/hide the overlay
 *   peel:capture-screenshot content -> worker  visible-tab PNG data URL
 *   peel:run-recipes       content -> worker   fetch bundles, run REA-5
 *   peel:job-started       content -> worker   write the capturing stub
 *   peel:job-failed        content -> worker   mark the stub failed
 *   peel:save-capture      content -> worker   persist job + downloads
 */

export interface ToggleOverlayMessage {
  type: 'peel:toggle';
}

export interface CaptureScreenshotMessage {
  type: 'peel:capture-screenshot';
}

export interface CaptureScreenshotResponse {
  ok: boolean;
  dataUrl: string | null;
  error: string | null;
}

export interface RunRecipesMessage {
  type: 'peel:run-recipes';
  /** External script URLs from the section 2.5 inventory (deduped there). */
  scriptUrls: string[];
  /** The page origin, excluded from the extracted API origins. */
  pageOrigin: string;
  /**
   * The peeled component's own tokens (root id, classes, child ids),
   * for the component recipe group: which bundle implements this
   * component, and what sits next to its code. Optional for backward
   * compatibility with older content scripts.
   */
  componentTokens?: string[];
  /** v0.9.0 (gap 7): inline script bodies, searched like bundles. */
  inlineScripts?: string[];
}

/** v0.9.0: content -> worker, fetch cross-origin stylesheets the page
 * cannot read (CORS), so states and tokens are captured from them. */
export interface FetchCssMessage {
  type: 'peel:fetch-css';
  urls: string[];
}

export interface FetchCssResponse {
  ok: boolean;
  sheets: { url: string; text: string }[];
}

export function isFetchCssMessage(value: unknown): value is FetchCssMessage {
  return (
    hasType(value, 'peel:fetch-css') &&
    Array.isArray((value as FetchCssMessage).urls) &&
    (value as FetchCssMessage).urls.every((u) => typeof u === 'string')
  );
}

export type RunRecipesResponse =
  | { ok: true; report: RecipeReport }
  | { ok: false; error: string };

export interface JobStartedMessage {
  type: 'peel:job-started';
  jobId: string;
  url: string;
  title: string;
  note: string;
  /** ISO 8601 timestamp of the Go click. */
  startedAt: string;
}

export interface JobFailedMessage {
  type: 'peel:job-failed';
  jobId: string;
  /** What went wrong, in plain words. */
  error: string;
}

/** Shared acknowledgement for the two job-lifecycle messages. */
export interface JobAckResponse {
  ok: boolean;
}

export interface SaveCaptureMessage {
  type: 'peel:save-capture';
  job: CaptureJob;
}

export interface SaveCaptureResponse {
  ok: boolean;
  error: string | null;
  /** File name of the generated Magic MD, or null when generation failed. */
  mdFileName: string | null;
}

// -- Deep Watch (Phase 2) ----------------------------------------------

/** Panel -> worker: start a Deep Watch for a finished job. */
export interface DeepStartMessage {
  type: 'peel:deep-start';
  jobId: string;
}

/** Panel (or the on-page chip, via content) -> worker: stop + harvest. */
export interface DeepStopMessage {
  type: 'peel:deep-stop';
  jobId: string;
}

export interface DeepStartStopResponse {
  ok: boolean;
  error: string | null;
}

/** Boot script -> worker: the arm token for the sender's tab. */
export interface DeepTokenRequestMessage {
  type: 'peel:deep-token-request';
}

export interface DeepTokenResponse {
  token: string | null;
}

/** Worker -> content: begin the watch UI + interaction recording. */
export interface DeepBeginMessage {
  type: 'peel:deep-begin';
  jobId: string;
  token: string;
  /** Digest root id of the peeled component (null when unknown). */
  rootId: string | null;
  /** The capture's selection rect, to re-find the component. */
  rect: { x: number; y: number; width: number; height: number };
}

/** Worker -> content: stop, harvest the page, hand everything back. */
export interface DeepEndMessage {
  type: 'peel:deep-end';
  token: string;
}

export interface DeepEndResponse {
  ok: boolean;
  /** Raw page-world records (unshaped; the worker shapes them). */
  rawRecords: unknown[];
  /** Raw interaction log (unshaped), or null when no watch ran. */
  interactions: unknown | null;
  componentFound: boolean;
}

export type PeelMessage =
  | ToggleOverlayMessage
  | CaptureScreenshotMessage
  | RunRecipesMessage
  | JobStartedMessage
  | JobFailedMessage
  | SaveCaptureMessage
  | DeepStartMessage
  | DeepStopMessage
  | DeepTokenRequestMessage
  | DeepBeginMessage
  | DeepEndMessage;

function hasType(value: unknown, type: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === type
  );
}

export function isToggleOverlayMessage(
  value: unknown,
): value is ToggleOverlayMessage {
  return hasType(value, 'peel:toggle');
}

export function isCaptureScreenshotMessage(
  value: unknown,
): value is CaptureScreenshotMessage {
  return hasType(value, 'peel:capture-screenshot');
}

export function isRunRecipesMessage(
  value: unknown,
): value is RunRecipesMessage {
  if (!hasType(value, 'peel:run-recipes')) return false;
  const msg = value as RunRecipesMessage;
  return (
    Array.isArray(msg.scriptUrls) &&
    msg.scriptUrls.every((u) => typeof u === 'string') &&
    typeof msg.pageOrigin === 'string' &&
    (msg.componentTokens === undefined ||
      (Array.isArray(msg.componentTokens) &&
        msg.componentTokens.every((t) => typeof t === 'string'))) &&
    (msg.inlineScripts === undefined ||
      (Array.isArray(msg.inlineScripts) && msg.inlineScripts.every((t) => typeof t === 'string')))
  );
}

export function isJobStartedMessage(
  value: unknown,
): value is JobStartedMessage {
  if (!hasType(value, 'peel:job-started')) return false;
  const msg = value as JobStartedMessage;
  return (
    typeof msg.jobId === 'string' &&
    typeof msg.url === 'string' &&
    typeof msg.title === 'string' &&
    typeof msg.note === 'string' &&
    typeof msg.startedAt === 'string'
  );
}

export function isJobFailedMessage(
  value: unknown,
): value is JobFailedMessage {
  if (!hasType(value, 'peel:job-failed')) return false;
  const msg = value as JobFailedMessage;
  return typeof msg.jobId === 'string' && typeof msg.error === 'string';
}

export function isDeepStartMessage(
  value: unknown,
): value is DeepStartMessage {
  return hasType(value, 'peel:deep-start') && typeof (value as DeepStartMessage).jobId === 'string';
}

export function isDeepStopMessage(
  value: unknown,
): value is DeepStopMessage {
  return hasType(value, 'peel:deep-stop') && typeof (value as DeepStopMessage).jobId === 'string';
}

export function isDeepTokenRequestMessage(
  value: unknown,
): value is DeepTokenRequestMessage {
  return hasType(value, 'peel:deep-token-request');
}

export function isDeepBeginMessage(
  value: unknown,
): value is DeepBeginMessage {
  if (!hasType(value, 'peel:deep-begin')) return false;
  const msg = value as DeepBeginMessage;
  return typeof msg.jobId === 'string' && typeof msg.token === 'string' && typeof msg.rect === 'object' && msg.rect !== null;
}

export function isDeepEndMessage(
  value: unknown,
): value is DeepEndMessage {
  return hasType(value, 'peel:deep-end') && typeof (value as DeepEndMessage).token === 'string';
}

export function isSaveCaptureMessage(
  value: unknown,
): value is SaveCaptureMessage {
  if (!hasType(value, 'peel:save-capture')) return false;
  const msg = value as SaveCaptureMessage;
  return (
    typeof msg.job === 'object' &&
    msg.job !== null &&
    typeof msg.job.id === 'string' &&
    typeof msg.job.evidence === 'object' &&
    msg.job.evidence !== null
  );
}

// -- Response shape guards (used by the content script) ---------------

export function isJobAckResponseShape(
  value: unknown,
): value is JobAckResponse {
  if (typeof value !== 'object' || value === null) return false;
  return typeof (value as JobAckResponse).ok === 'boolean';
}

export function isCaptureScreenshotResponseShape(
  value: unknown,
): value is CaptureScreenshotResponse {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as CaptureScreenshotResponse;
  return typeof v.ok === 'boolean' && (v.dataUrl === null || typeof v.dataUrl === 'string');
}

export function isRunRecipesResponseShape(
  value: unknown,
): value is RunRecipesResponse {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as RunRecipesResponse;
  if (v.ok === true) {
    return typeof v.report === 'object' && v.report !== null;
  }
  return v.ok === false && typeof v.error === 'string';
}

export function isSaveCaptureResponseShape(
  value: unknown,
): value is SaveCaptureResponse {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as SaveCaptureResponse;
  return (
    typeof v.ok === 'boolean' &&
    (v.error === null || typeof v.error === 'string') &&
    (v.mdFileName === null || typeof v.mdFileName === 'string')
  );
}
