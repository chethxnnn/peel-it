import { extractApiOrigins, runRecipes, type CorpusFile } from '../capture/recipes';
import { generateMagicMd } from '../generate/generate';
import type {
  CaptureJob,
  FailedFile,
  FetchedFile,
  RecipeReport,
} from '../shared/evidence';
import {
  isCaptureScreenshotMessage,
  isRunRecipesMessage,
  isSaveCaptureMessage,
  type CaptureScreenshotResponse,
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
 * generated markdown is stored inside the job record for Step 4.
 */

const MENU_ID = 'peel-it-capture';
const TOGGLE_MESSAGE: ToggleOverlayMessage = { type: 'peel:toggle' };

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: 'Capture with Peel It',
    contexts: ['page', 'selection', 'image', 'link'],
  });
});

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

// -- C9: persistence (session only) and harness downloads --------------

const JOBS_INDEX_KEY = 'peel:jobs';

function jobKey(id: string): string {
  return `peel:job:${id}`;
}

async function persistJob(job: CaptureJob): Promise<void> {
  try {
    await chrome.storage.session.set({ [jobKey(job.id)]: job });
  } catch {
    // Session storage quota is finite and a large screenshot crop can
    // exceed it. Retry with the evidence alone: the evidence is the
    // product, the screenshot is an attachment.
    await chrome.storage.session.set({
      [jobKey(job.id)]: { ...job, screenshotDataUrl: null },
    });
  }
  const stored = await chrome.storage.session.get(JOBS_INDEX_KEY);
  const existing: unknown = stored[JOBS_INDEX_KEY];
  const ids = Array.isArray(existing)
    ? existing.filter((v): v is string => typeof v === 'string')
    : [];
  if (!ids.includes(job.id)) ids.push(job.id);
  await chrome.storage.session.set({ [JOBS_INDEX_KEY]: ids });
}

function stampOf(iso: string): string {
  return iso.replace(/[:.]/g, '-');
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
  // Downloads: the Magic MD is the primary artifact; the evidence
  // JSON and the screenshot crop travel beside it as the Evidence
  // Pack the MD refers to.
  const stamp = stampOf(job.evidence.captureFacts.capturedAt);
  try {
    if (markdown !== null && mdFileName !== null) {
      await downloadTextFile(mdFileName, markdown, 'text/markdown');
    }
    await downloadTextFile(
      `peel-evidence-${stamp}.json`,
      JSON.stringify(job.evidence, null, 2),
      'application/json',
    );
    if (job.screenshotDataUrl !== null) {
      await chrome.downloads.download({
        url: job.screenshotDataUrl,
        filename: `peel-screenshot-${stamp}.png`,
        saveAs: false,
      });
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
  if (isSaveCaptureMessage(message)) {
    void handleSaveCapture(message.job).then(sendResponse);
    return true;
  }
  return false;
});
