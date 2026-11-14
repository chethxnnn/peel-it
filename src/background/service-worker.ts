import { extractApiOrigins, runRecipes, type CorpusFile } from '../capture/recipes';
import { generateMagicMd } from '../generate/generate';
import {
  JOBS_INDEX_KEY,
  isCaptureStub,
  jobStorageKey,
  type CaptureJob,
  type CaptureStub,
  type FailedFile,
  type FetchedFile,
  type RecipeReport,
  type StoredJobRecord,
} from '../shared/evidence';
import {
  isCaptureScreenshotMessage,
  isJobFailedMessage,
  isJobStartedMessage,
  isRunRecipesMessage,
  isSaveCaptureMessage,
  type CaptureScreenshotResponse,
  type JobAckResponse,
  type RunRecipesResponse,
  type SaveCaptureResponse,
  type ToggleOverlayMessage,
} from '../shared/messages';

/**
 * Peel It background service worker.
 *
 * Activation (Step 1): three doors, one behaviour - toggle the overlay
 * on the active tab (toolbar action, Alt+L command, context menu).
 *
 * Capture (Step 2): the half of the pipeline that must not live in the
 * page: photograph the visible tab (C1), fetch the page's bundles and
 * run the REA-5 recipe pass over them (C8), and persist finished jobs
 * to chrome.storage.session (C9).
 *
 * Generation (Step 3): at save time the worker runs the template
 * engine over the evidence and downloads the Magic MD as the primary
 * artifact, with the evidence JSON and the screenshot crop beside it
 * (together they are the Evidence Pack the MD refers to). The
 * generated markdown is stored inside the job record.
 *
 * Panel feed (Step 4): a capture writes a small stub record the
 * moment Go is pressed (peel:job-started), so the side panel can
 * show its single writing line immediately; saving replaces the stub
 * with the full job, and a failed save rewrites it as failed
 * (peel:job-failed). Everything lives in chrome.storage.session.
 */

const MENU_ID = 'peel-it-capture';
const PANEL_MENU_ID = 'peel-it-open-panel';
const TOGGLE_MESSAGE: ToggleOverlayMessage = { type: 'peel:toggle' };

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: 'Capture with Peel It',
    contexts: ['page', 'selection', 'image', 'link'],
  });
  // The panel's explicit door: right-click the toolbar icon. (The
  // icon's left-click starts a peel, and Chrome's own side panel
  // button in the toolbar lists Peel It too.)
  chrome.contextMenus.create({
    id: PANEL_MENU_ID,
    title: 'Open Peel It panel',
    contexts: ['action'],
  });
});

/** Best-effort panel open. chrome.sidePanel.open needs a user-gesture
 * context; callers that lack one simply no-op. */
async function openPanel(tabId: number | undefined): Promise<void> {
  if (tabId === undefined) return;
  try {
    await chrome.sidePanel.open({ tabId });
  } catch {
    // No gesture context or panel unavailable: the other doors
    // (toolbar side panel button, icon right-click menu) still work.
  }
}

async function toggleOverlayOnTab(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, TOGGLE_MESSAGE);
  } catch {
    // No content script is listening - the page is one extensions
    // cannot touch (chrome://, the Web Store, a PDF viewer). There is
    // nothing to activate and nothing to report; activation is a no-op
    // there by design.
  }
}

async function toggleOverlayOnActiveTab(): Promise<void> {
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  if (tab?.id !== undefined) {
    await toggleOverlayOnTab(tab.id);
  }
}

chrome.action.onClicked.addListener(() => {
  void toggleOverlayOnActiveTab();
});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'activate-peel') {
    void toggleOverlayOnActiveTab();
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID && tab?.id !== undefined) {
    void toggleOverlayOnTab(tab.id);
  }
  if (info.menuItemId === PANEL_MENU_ID) {
    void openPanel(tab?.id);
  }
});

// -- C1: visible-tab screenshot ---------------------------------------

async function handleScreenshot(
  sender: chrome.runtime.MessageSender,
): Promise<CaptureScreenshotResponse> {
  const windowId = sender.tab?.windowId;
  if (windowId === undefined) {
    return { ok: false, dataUrl: null, error: 'No tab window to photograph.' };
  }
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, {
      format: 'png',
    });
    return { ok: true, dataUrl, error: null };
  } catch (err) {
    return {
      ok: false,
      dataUrl: null,
      error: err instanceof Error ? err.message : 'captureVisibleTab failed.',
    };
  }
}

// -- C8: fetch bundles and run the recipe pass ------------------------

const MAX_FETCH_FILES = 30;
const MAX_FILE_CHARS = 1_500_000; // approx 1.5 MB of text per bundle
const MAX_TOTAL_CHARS = 6_000_000; // approx 6 MB across the whole pass
const FETCH_TIMEOUT_MS = 8_000;

function basenameOf(url: string): string {
  try {
    const parsed = new URL(url);
    const last = parsed.pathname.split('/').filter(Boolean).pop();
    return last !== undefined && last !== '' ? last : parsed.hostname;
  } catch {
    return url;
  }
}

async function fetchOne(
  url: string,
): Promise<{ text: string } | { failure: string }> {
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    // blob: and data: script URLs belong to the page's own realm; the
    // worker cannot fetch them. Reported, never silently skipped.
    return { failure: 'not fetchable from the service worker (non-http URL)' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return { failure: `HTTP ${response.status}` };
    const text = await response.text();
    return { text: text.slice(0, MAX_FILE_CHARS) };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { failure: `timed out after ${FETCH_TIMEOUT_MS} ms` };
    }
    return {
      failure: err instanceof Error ? err.message : 'fetch failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function handleRunRecipes(
  scriptUrls: string[],
  pageOrigin: string,
): Promise<RunRecipesResponse> {
  try {
    const unique = [...new Set(scriptUrls)].slice(0, MAX_FETCH_FILES);
    const settled = await Promise.all(
      unique.map(async (url) => ({ url, result: await fetchOne(url) })),
    );

    const corpus: CorpusFile[] = [];
    const filesFetched: FetchedFile[] = [];
    const failedFiles: FailedFile[] = [];
    let totalChars = 0;
    for (const { url, result } of settled) {
      if ('failure' in result) {
        failedFiles.push({ url, reason: result.failure });
        continue;
      }
      if (totalChars + result.text.length > MAX_TOTAL_CHARS) {
        failedFiles.push({
          url,
          reason: 'skipped: total bundle cap (6 MB) reached',
        });
        continue;
      }
      totalChars += result.text.length;
      const name = basenameOf(url);
      corpus.push({ name, text: result.text });
      filesFetched.push({ url, file: name, bytes: result.text.length });
    }

    const report: RecipeReport = {
      results: runRecipes(corpus),
      apiOrigins: extractApiOrigins(
        corpus.map((f) => f.text),
        pageOrigin,
      ),
      filesFetched,
      failedFiles,
      totalBytesSearched: totalChars,
    };
    return { ok: true, report };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Recipe pass failed.',
    };
  }
}

// -- Job records: stubs at Go time, full jobs at save time -----------

async function addToJobsIndex(id: string): Promise<void> {
  const stored = await chrome.storage.session.get(JOBS_INDEX_KEY);
  const existing: unknown = stored[JOBS_INDEX_KEY];
  const ids = Array.isArray(existing)
    ? existing.filter((v): v is string => typeof v === 'string')
    : [];
  if (!ids.includes(id)) ids.push(id);
  await chrome.storage.session.set({ [JOBS_INDEX_KEY]: ids });
}

/**
 * The stub is what lets the side panel show "Writing your MD file..."
 * from the moment Go is pressed: the full job does not exist yet, so
 * the panel gets this tiny record under the same key instead.
 */
async function handleJobStarted(message: {
  jobId: string;
  url: string;
  title: string;
  note: string;
  startedAt: string;
}): Promise<JobAckResponse> {
  const stub: CaptureStub = {
    kind: 'stub',
    id: message.jobId,
    status: 'capturing',
    startedAt: message.startedAt,
    url: message.url,
    title: message.title,
    note: message.note,
    error: null,
  };
  try {
    await chrome.storage.session.set({ [jobStorageKey(stub.id)]: stub });
    await addToJobsIndex(stub.id);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/**
 * A save that failed must still surface in the panel. The stub keeps
 * its capture facts and gains the error; it is a tiny record, so the
 * write routinely succeeds even when the full job did not fit.
 */
async function handleJobFailed(message: {
  jobId: string;
  error: string;
}): Promise<JobAckResponse> {
  try {
    const key = jobStorageKey(message.jobId);
    const stored = await chrome.storage.session.get(key);
    const existing = stored[key] as StoredJobRecord | undefined;
    const base: CaptureStub =
      existing !== undefined && isCaptureStub(existing)
        ? existing
        : {
            kind: 'stub',
            id: message.jobId,
            status: 'capturing',
            startedAt: new Date().toISOString(),
            url: '',
            title: '',
            note: '',
            error: null,
          };
    const failed: CaptureStub = {
      ...base,
      status: 'failed',
      error: message.error,
    };
    await chrome.storage.session.set({ [key]: failed });
    await addToJobsIndex(failed.id);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

// -- C9: persistence (session only) and harness downloads --------------

async function persistJob(job: CaptureJob): Promise<void> {
  try {
    await chrome.storage.session.set({ [jobStorageKey(job.id)]: job });
  } catch {
    // Session storage quota is finite and a large screenshot crop can
    // exceed it. Retry with the evidence alone: the evidence is the
    // product, the screenshot is an attachment.
    await chrome.storage.session.set({
      [jobStorageKey(job.id)]: { ...job, screenshotDataUrl: null },
    });
  }
  await addToJobsIndex(job.id);
}

async function downloadTextFile(
  filename: string,
  text: string,
  mime: string,
): Promise<void> {
  const url = `data:${mime};charset=utf-8,${encodeURIComponent(text)}`;
  await chrome.downloads.download({ url, filename, saveAs: false });
}

async function handleSaveCapture(
  job: CaptureJob,
): Promise<SaveCaptureResponse> {
  // Step 3: generate the Magic MD from the evidence. Generation is a
  // pure function and the golden tests pin its behaviour; if it ever
  // throws (template/engine drift), the capture still saves and the
  // card reports the evidence wording instead of the MD wording.
  let markdown: string | null = null;
  let mdFileName: string | null = null;
  try {
    const generated = generateMagicMd(job.evidence);
    markdown = generated.markdown;
    mdFileName = generated.fileName;
  } catch {
    markdown = null;
    mdFileName = null;
  }
  const enriched: CaptureJob = { ...job, markdown, mdFileName };

  try {
    await persistJob(enriched);
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error ? err.message : 'Session storage write failed.',
      mdFileName: null,
    };
  }
  // Downloads: ONLY the Magic MD lands in the user's Downloads folder
  // automatically - one peel, one file (product rule, set by the user
  // 14 Nov 2026 after three files per capture proved noisy). The
  // evidence JSON and screenshot crop stay in the session job record;
  // the side panel's "Download evidence pack" button delivers them on
  // demand, which is exactly when Lane B+ needs them.
  try {
    if (markdown !== null && mdFileName !== null) {
      await downloadTextFile(mdFileName, markdown, 'text/markdown');
    }
  } catch {
    // Downloads are delivery, not the record: the job is already in
    // session storage. A blocked download must not fail the capture.
  }
  return { ok: true, error: null, mdFileName };
}

// -- Message routing ----------------------------------------------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (isCaptureScreenshotMessage(message)) {
    void handleScreenshot(sender).then(sendResponse);
    return true;
  }
  if (isRunRecipesMessage(message)) {
    void handleRunRecipes(message.scriptUrls, message.pageOrigin).then(
      sendResponse,
    );
    return true;
  }
  if (isJobStartedMessage(message)) {
    void handleJobStarted(message).then(sendResponse);
    // The user's click on Peel it is the gesture: try to surface the
    // panel right as writing begins. If Chrome does not honour the
    // gesture through the message hop, this no-ops and the panel's
    // other doors apply.
    void openPanel(sender.tab?.id);
    return true;
  }
  if (isJobFailedMessage(message)) {
    void handleJobFailed(message).then(sendResponse);
    return true;
  }
  if (isSaveCaptureMessage(message)) {
    void handleSaveCapture(message.job).then(sendResponse);
    return true;
  }
  return false;
});
