import { RECIPES, componentRecipes, extractApiOrigins, runRecipes, type CorpusFile } from '../capture/recipes';
import { compactMagicMd, generateMagicMd } from '../generate/generate';
import { lessonFileName, toLesson } from '../generate/lesson';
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
  isDeepStartMessage,
  isDeepStopMessage,
  isDeepTokenRequestMessage,
  isFetchCssMessage,
  isJobFailedMessage,
  isJobStartedMessage,
  isRunRecipesMessage,
  isSaveCaptureMessage,
  type CaptureScreenshotResponse,
  type DeepEndResponse,
  type DeepStartStopResponse,
  type DeepTokenResponse,
  type JobAckResponse,
  type RunRecipesResponse,
  type SaveCaptureResponse,
  type ToggleOverlayMessage,
} from '../shared/messages';
import {
  deepArmKey,
  type DeepArm,
  type DeepWatch,
} from '../shared/evidence';
import {
  componentTokens,
  shapeDeepRecords,
  shapeUrl,
  type BaselineEntry,
  type RawDeepRecord,
} from '../deep/shape';
import { scrubTokenLike } from '../capture/redact';
import { pickRegionCalls } from '../analysis/region-calls';
import { loadSession } from '../netmode/store';
import { deliver, siteOf, textDataUrl } from '../shared/output';
import { dataUrlBytes, zip } from '../shared/zip';
import type { TokenSet } from '../design-system/build';
import { isBlockedHost, loadSettings } from '../shared/settings';
import { summarizeInteractions, type RawInteractionLog } from '../deep/interactions';
import {
  activeNetSession,
  linkPeel,
  markBug,
  noteLastMark,
  recordFromPage,
  setNetExporter,
  startNetSession,
  stopNetSession,
} from '../netmode/recorder';
import { NET_INDEX_KEY, type NetInteraction, type NetOptions, type NetSessionMeta, type NetUiChange } from '../netmode/types';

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

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    void chrome.tabs.create({ url: chrome.runtime.getURL('src/onboarding/index.html') });
  }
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
  if (command === 'activate-network') {
    void openNetworkOnActiveTab('combined');
  }
  if (command === 'activate-debug') {
    void openNetworkOnActiveTab('debug');
  }
  if (command === 'activate-design') {
    void openDesignOnActiveTab();
  }
});

// -- Network mode (v0.9.0) ----------------------------------------------

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function openNetworkOnActiveTab(mode = 'network'): Promise<{ ok: boolean; error: string | null }> {
  const tab = await activeTab();
  if (tab?.id === undefined) return { ok: false, error: 'No active tab.' };
  if (activeNetSession(tab.id) !== null) return { ok: true, error: null };
  const settings = await loadSettings();
  if (tab.url && isBlockedHost(siteOf(tab.url), settings.blockedSites)) {
    return { ok: false, error: 'This site is on your blocked list (Settings > Privacy). Peel It will not record it.' };
  }
  try {
    await chrome.tabs.sendMessage(tab.id, {
      type: 'peel:net-prompt',
      mode,
      defaults: {
        filter: settings.netFilter,
        scope: settings.netScope,
        reload: settings.netReload,
        includeSecrets: settings.keepSecrets,
        consoleLevels: settings.consoleLevels,
        ignoreThirdParty: settings.ignoreThirdParty,
        strict: settings.redaction === 'strict',
      },
    });
    return { ok: true, error: null };
  } catch {
    return { ok: false, error: 'Peel It cannot run on this page (browser pages, the Web Store and PDFs are off limits). Reload the tab if it was open before Peel It was installed.' };
  }
}

// -- Design System mode (v1.0) ------------------------------------------

export const DESIGN_INDEX_KEY = 'peel:design:index';

async function openDesignOnActiveTab(): Promise<{ ok: boolean; error: string | null }> {
  const tab = await activeTab();
  if (tab?.id === undefined) return { ok: false, error: 'No active tab.' };
  const settings = await loadSettings();
  if (tab.url && isBlockedHost(siteOf(tab.url), settings.blockedSites)) {
    return { ok: false, error: 'This site is on your blocked list (Settings > Privacy).' };
  }
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'peel:design-scan' });
    return { ok: true, error: null };
  } catch {
    return { ok: false, error: 'Peel It cannot run on this page. Reload the tab if it was open before Peel It was installed.' };
  }
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
}

/** Raw samples of earlier scans of the same site (this session), newest first. */
async function designPrior(host: string): Promise<unknown[]> {
  const got = await chrome.storage.session.get(DESIGN_INDEX_KEY);
  const ids = Array.isArray(got[DESIGN_INDEX_KEY]) ? (got[DESIGN_INDEX_KEY] as string[]) : [];
  if (ids.length === 0 || host === '') return [];
  const recs = await chrome.storage.session.get(ids.map((id) => `peel:design:${id}`));
  const out: unknown[] = [];
  for (const id of [...ids].reverse()) {
    const r = recs[`peel:design:${id}`] as { tokens?: TokenSet; sample?: unknown } | undefined;
    if (!r?.sample || !r.tokens) continue;
    try {
      if (new URL(r.tokens.url).hostname !== host) continue;
    } catch {
      continue;
    }
    out.push(r.sample);
    break; // the newest one already holds every earlier page of this site
  }
  return out;
}

/** Crop each component out of one capture of the visible tab. */
async function designShots(windowId: number, shots: { name: string; rect: { x: number; y: number; w: number; h: number } }[], dpr: number): Promise<{ name: string; dataUrl: string }[]> {
  try {
    const shot = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    const bmp = await createImageBitmap(await (await fetch(shot)).blob());
    const out: { name: string; dataUrl: string }[] = [];
    for (const s of shots.slice(0, 8)) {
      const pad = 12;
      const x = Math.max(0, Math.round((s.rect.x - pad) * dpr));
      const y = Math.max(0, Math.round((s.rect.y - pad) * dpr));
      const w = Math.min(bmp.width - x, Math.round((s.rect.w + pad * 2) * dpr));
      const h = Math.min(bmp.height - y, Math.round((s.rect.h + pad * 2) * dpr));
      if (w < 4 || h < 4) continue;
      const c = new OffscreenCanvas(w, h);
      c.getContext('2d')?.drawImage(bmp, x, y, w, h, 0, 0, w, h);
      const blob = await c.convertToBlob({ type: 'image/png' });
      out.push({ name: s.name, dataUrl: bytesToDataUrl(new Uint8Array(await blob.arrayBuffer()), 'image/png') });
    }
    return out;
  } catch {
    return [];
  }
}

async function saveDesign(
  tokens: TokenSet,
  files: { name: string; text?: string; dataUrl?: string }[],
  sample?: unknown,
): Promise<{ ok: boolean; error?: string; id?: string }> {
  try {
    const settings = await loadSettings();
    const site = siteOf(tokens.url);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const base = `peel-design-${site}-${stamp}`;
    const entries = files.map((f) => ({ name: `${base}/${f.name}`, data: f.dataUrl ? dataUrlBytes(f.dataUrl) : (f.text ?? '') }));
    // v1.2: one download (DESIGN.md is inside; the panel copies it directly).
    await deliver(bytesToDataUrl(zip(entries), 'application/zip'), `${base}.zip`, { site, settings });
    const id = `d${Date.now().toString(36)}`;
    const got = await chrome.storage.session.get(DESIGN_INDEX_KEY);
    let ids = Array.isArray(got[DESIGN_INDEX_KEY]) ? (got[DESIGN_INDEX_KEY] as string[]) : [];
    // A merged scan supersedes the earlier scans of the same site.
    if ((tokens.pages?.length ?? 1) > 1) {
      const recs = ids.length ? await chrome.storage.session.get(ids.map((x) => `peel:design:${x}`)) : {};
      const same = ids.filter((x) => {
        const r = recs[`peel:design:${x}`] as { tokens?: TokenSet } | undefined;
        try {
          return r?.tokens !== undefined && new URL(r.tokens.url).hostname === new URL(tokens.url).hostname;
        } catch {
          return false;
        }
      });
      if (same.length > 0) {
        await chrome.storage.session.remove(same.map((x) => `peel:design:${x}`));
        ids = ids.filter((x) => !same.includes(x));
      }
    }
    await chrome.storage.session.set({
      [`peel:design:${id}`]: { id, base, at: new Date().toISOString(), tokens, files, sample },
      [DESIGN_INDEX_KEY]: [...ids, id].slice(-20),
    });
    return { ok: true, id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const OFFSCREEN_URL = 'src/offscreen/offscreen.html';
let offscreenCreating: Promise<void> | null = null;

async function ensureOffscreen(): Promise<void> {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });
  if (contexts.length > 0) return;
  offscreenCreating ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: [chrome.offscreen.Reason.BLOBS],
      justification: 'Build the Network mode markdown file as a Blob so it can be downloaded at any size.',
    })
    .finally(() => {
      offscreenCreating = null;
    });
  await offscreenCreating;
}

/** The Magic MDs a recording links to (Combined mode), for its Master File. */
async function linkedPeels(meta: NetSessionMeta): Promise<{ jobId: string; title: string; at: number; markdown: string; digest: string }[]> {
  const list = meta.peels ?? [];
  if (list.length === 0) return [];
  const got = await chrome.storage.session.get(list.map((p) => jobStorageKey(p.jobId)));
  const out: { jobId: string; title: string; at: number; markdown: string; digest: string }[] = [];
  for (const p of list) {
    const job = got[jobStorageKey(p.jobId)] as CaptureJob | undefined;
    if (!job?.markdown) continue;
    out.push({ ...p, markdown: job.markdown, digest: job.evidence.domDigest?.rendered ?? '' });
  }
  return out;
}

setNetExporter(async (meta: NetSessionMeta) => {
  await ensureOffscreen();
  const settings = await loadSettings();
  const peels = await linkedPeels(meta);
  const res = (await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'peel:net-export',
    meta,
    peels,
    mdLength: settings.mdLength,
    extras: settings.extras,
  })) as
    | { ok: boolean; files?: { url: string; fileName: string; bytes: number; primary: boolean }[]; fileName?: string; bytes?: number; error?: string }
    | undefined;
  if (!res?.ok || !res.files || res.files.length === 0) throw new Error(res?.error ?? 'export failed');
  const site = siteOf(meta.pageUrl);
  for (const f of res.files) await deliver(f.url, f.fileName, { site, settings });
  const primary = res.files.find((f) => f.primary) ?? res.files[0];
  return { fileName: primary?.fileName ?? 'peel.md', bytes: primary?.bytes ?? 0 };
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'peel-net') return;
  const tabId = port.sender?.tab?.id;
  if (tabId === undefined) return;
  port.onMessage.addListener((msg: unknown) => {
    const m = msg as { type?: string; interactions?: NetInteraction[]; ui?: NetUiChange[] };
    if (m.type === 'batch') void recordFromPage(tabId, { interactions: m.interactions ?? [], ui: m.ui ?? [] });
  });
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

/** Raw fetch URLs never reach the evidence: origin + path only, then scrubbed. */
function stripQuery(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.split(/[?#]/)[0] ?? url;
  }
}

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

function recipesWithComponent(tokens: string[]) {
  return [...RECIPES, ...componentRecipes(tokens)];
}

async function handleFetchCss(urls: string[]): Promise<{ ok: boolean; sheets: { url: string; text: string }[] }> {
  const sheets: { url: string; text: string }[] = [];
  let total = 0;
  await Promise.all(
    urls.slice(0, 10).map(async (url) => {
      if (!/^https?:/.test(url)) return;
      try {
        const res = await fetch(url, { credentials: 'omit' });
        if (!res.ok) return;
        const text = await res.text();
        if (total + text.length > 4_000_000) return;
        total += text.length;
        sheets.push({ url, text });
      } catch {
        // unreachable sheet: reported as unreadable by the caller
      }
    }),
  );
  return { ok: true, sheets };
}

async function handleRunRecipes(
  scriptUrls: string[],
  pageOrigin: string,
  tokens: string[] = [],
  inlineScripts: string[] = [],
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
        failedFiles.push({ url: scrubTokenLike(stripQuery(url)), reason: result.failure });
        continue;
      }
      if (totalChars + result.text.length > MAX_TOTAL_CHARS) {
        failedFiles.push({
          url: scrubTokenLike(stripQuery(url)),
          reason: 'skipped: total bundle cap (6 MB) reached',
        });
        continue;
      }
      totalChars += result.text.length;
      const name = scrubTokenLike(basenameOf(url));
      corpus.push({ name, text: result.text });
      filesFetched.push({ url: scrubTokenLike(stripQuery(url)), file: name, bytes: result.text.length });
    }
    // v0.9.0 (gap 7): inline scripts join the corpus under stable names.
    inlineScripts.forEach((text, i) => {
      if (totalChars + text.length > MAX_TOTAL_CHARS) return;
      totalChars += text.length;
      corpus.push({ name: `inline-script-${i + 1}`, text });
      filesFetched.push({ url: `(inline <script> #${i + 1} in the page)`, file: `inline-script-${i + 1}`, bytes: text.length });
    });

    const report: RecipeReport = {
      results: runRecipes(corpus, [...recipesWithComponent(tokens)]),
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


/**
 * v1.2: give a region capture the real calls of this tab's recording
 * (running, or ended in the last hour on the same site).
 */
async function attachRecordedCalls(job: CaptureJob, tabId: number): Promise<void> {
  try {
    let meta: NetSessionMeta | null = activeNetSession(tabId);
    if (meta === null) {
      const got = await chrome.storage.session.get(NET_INDEX_KEY);
      const ids = Array.isArray(got[NET_INDEX_KEY]) ? (got[NET_INDEX_KEY] as string[]) : [];
      const metas = ids.length > 0 ? await chrome.storage.session.get(ids.map((id) => `peel:net:${id}`)) : {};
      const host = siteOf(job.evidence.captureFacts.url);
      const hourAgo = Date.now() - 60 * 60 * 1000;
      meta =
        ids
          .map((id) => metas[`peel:net:${id}`] as NetSessionMeta | undefined)
          .filter((m): m is NetSessionMeta => m !== undefined && m.tabId === tabId && siteOf(m.pageUrl) === host && Date.parse(m.endedAt ?? m.startedAt) > hourAgo)
          .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0] ?? null;
    }
    if (meta === null) return;
    const data = await loadSession(meta.id);
    const picked = pickRegionCalls(data.calls, job.evidence.domDigest?.rendered ?? '');
    if (picked.length === 0) return;
    job.evidence.networkSummary.recorded = picked;
    job.evidence.networkSummary.recordedFrom = `${meta.endedAt === null ? 'still running' : 'ended'}, started ${meta.startedAt}, ${data.calls.length} calls`;
  } catch {
    // The capture stands without it.
  }
}

/** v1.0: the mode a peel was started in, per tab (Peel, Learn, Combined). */
const captureMode = new Map<number, string>();

async function handleSaveCapture(
  job: CaptureJob,
  tabId?: number,
): Promise<SaveCaptureResponse> {
  // Step 3: generate the Magic MD from the evidence. Generation is a
  // pure function and the golden tests pin its behaviour; if it ever
  // throws (template/engine drift), the capture still saves and the
  // card reports the evidence wording instead of the MD wording.
  const mode = tabId !== undefined ? (captureMode.get(tabId) ?? 'peel') : 'peel';
  if (tabId !== undefined) captureMode.delete(tabId);
  let markdown: string | null = null;
  let mdFileName: string | null = null;
  if (tabId !== undefined) await attachRecordedCalls(job, tabId);
  try {
    const generated = generateMagicMd(job.evidence);
    markdown = generated.markdown;
    mdFileName = generated.fileName;
    if (mode === 'learn') {
      markdown = toLesson(markdown);
      mdFileName = lessonFileName(mdFileName);
    }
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
  // v1.0 Combined: a peel made while this tab records is linked to the
  // recording, and lands in its Master File.
  if (tabId !== undefined && activeNetSession(tabId) !== null) {
    const label = job.evidence.captureFacts.selection.elementLabel ?? job.evidence.captureFacts.title;
    await linkPeel(tabId, { jobId: job.id, at: Date.now(), title: label || 'Component' });
  }
  // Downloads: one peel, one file by default (product rule, 14 Nov 2026).
  // v1.0: Settings > Files picks short, full or both, and where they go.
  try {
    if (markdown !== null && mdFileName !== null) {
      const settings = await loadSettings();
      const site = siteOf(job.evidence.captureFacts.url);
      const short = mode === 'learn' ? markdown : compactMagicMd(markdown);
      // v1.2: one capture, one download. Several files go out as one zip.
      const parts: { name: string; data: string | Uint8Array; url: () => string }[] = [];
      if (settings.mdLength === 'short' || settings.mdLength === 'both') {
        parts.push({ name: mdFileName, data: short, url: () => textDataUrl(short) });
      }
      if (settings.mdLength === 'full' || (settings.mdLength === 'both' && short !== markdown)) {
        const name = settings.mdLength === 'both' ? mdFileName.replace(/\.md$/, '-full.md') : mdFileName;
        const md = markdown;
        parts.push({ name, data: md, url: () => textDataUrl(md) });
      }
      if (settings.extras.includes('evidence')) {
        const json = JSON.stringify(job.evidence, null, 2);
        parts.push({ name: mdFileName.replace(/\.md$/, '-evidence.json'), data: json, url: () => textDataUrl(json, 'application/json') });
      }
      if (settings.extras.includes('screenshot') && job.screenshotDataUrl !== null) {
        const shot = job.screenshotDataUrl;
        parts.push({ name: mdFileName.replace(/\.md$/, '.png'), data: dataUrlBytes(shot), url: () => shot });
      }
      const only = parts.length === 1 ? parts[0] : undefined;
      if (only !== undefined) await deliver(only.url(), only.name, { site, settings });
      else if (parts.length > 1)
        await deliver(bytesToDataUrl(zip(parts.map((p) => ({ name: p.name, data: p.data }))), 'application/zip'), mdFileName.replace(/\.md$/, '.zip'), { site, settings });
    }
  } catch {
    // Downloads are delivery, not the record: the job is already in
    // session storage. A blocked download must not fail the capture.
  }
  return { ok: true, error: null, mdFileName };
}

// -- Deep Watch (Phase 2) ------------------------------------------------
//
// A Deep Watch arms one tab for one finished job: the page-world
// recorder is registered for the tab's origin at document_start, the
// tab reloads (so load-time calls are recorded too), the content
// script watches the user's interaction with the component, and the
// extension's own webRequest listeners keep an extension-grade
// baseline (method, URL, status) for cross-checking. On stop,
// everything is shaped (redaction, truncation, relevance) and merged
// into the job's evidence; the Magic MD is regenerated in place.

const DEEP_BOOT_ID = 'peel-deep-boot';
const DEEP_RECORDER_ID = 'peel-deep-recorder';
const BASELINE_CAP = 400;

const earlyStatus = new Map<string, number>();
const baselineByTab = new Map<string, Map<string, BaselineEntry & { seen: number }>>();

function baselineFor(tabId: number): Map<string, BaselineEntry & { seen: number }> {
  const key = String(tabId);
  let map = baselineByTab.get(key);
  if (!map) {
    map = new Map();
    baselineByTab.set(key, map);
  }
  return map;
}

async function armForTab(tabId: number): Promise<DeepArm | null> {
  const stored = await chrome.storage.session.get(deepArmKey(tabId));
  const arm = stored[deepArmKey(tabId)] as DeepArm | undefined;
  return arm ?? null;
}

async function anyArm(): Promise<DeepArm | null> {
  const all = await chrome.storage.session.get(null);
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith('peel:deep-arm:')) return value as DeepArm;
  }
  return null;
}

// webRequest baseline listeners: registered once, active only while
// an arm exists for the tab. Observation only (no blocking).
//
// CAPABILITY GUARD (v0.5.1 hotfix): on some Chrome builds/profiles
// chrome.webRequest evaluates to undefined inside the service worker
// even with the permission declared, and a top-level read of
// chrome.webRequest.onBeforeRequest then throws during module
// evaluation, taking the whole worker (and every other listener)
// down with it. The baseline is an enhancement, never a reason to
// kill the extension: registration is guarded, and Deep Watch
// reports the baseline as unavailable in its coverage note when the
// API is absent.
export function isWebRequestAvailable(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    typeof chrome.webRequest === 'object' &&
    chrome.webRequest !== null &&
    typeof chrome.webRequest.onBeforeRequest?.addListener === 'function'
  );
}

if (isWebRequestAvailable()) {
  chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;
    // v0.7.0: the extension's own chunks (chrome-extension://...) were
    // landing in the user's call table, extension id and all.
    if (!details.url.startsWith('http://') && !details.url.startsWith('https://')) return;
    void armForTab(details.tabId).then((arm) => {
      if (!arm) return;
      const map = baselineFor(details.tabId);
      if (map.size >= BASELINE_CAP) {
        const first = map.keys().next().value;
        if (first !== undefined) map.delete(first);
      }
      map.set(details.requestId, {
        method: details.method,
        url: shapeUrl(details.url),
        status: earlyStatus.get(details.requestId) ?? null,
        seen: Date.now(),
      });
    });
  },
  { urls: ['<all_urls>'] },
);
  chrome.webRequest.onCompleted.addListener(
    (details) => {
      if (details.tabId < 0) return;
      const entry = baselineByTab.get(String(details.tabId))?.get(details.requestId);
      if (entry) {
        entry.status = details.statusCode;
      } else {
        // v0.7.0 RACE FIX: onBeforeRequest records the row only after an
        // async arm lookup, so fast responses (cache hits, localhost)
        // completed first and their status was lost ("-" in the table).
        earlyStatus.set(details.requestId, details.statusCode);
        if (earlyStatus.size > BASELINE_CAP) {
          const first = earlyStatus.keys().next().value;
          if (first !== undefined) earlyStatus.delete(first);
        }
      }
    },
    { urls: ['<all_urls>'] },
  );
  chrome.webRequest.onErrorOccurred.addListener(
    (details) => {
      if (details.tabId < 0) return;
      baselineByTab.get(String(details.tabId))?.delete(details.requestId);
    },
    { urls: ['<all_urls>'] },
  );
}

/** Built paths of the never-matching manifest entries (boot + recorder). */
function deepScriptPaths(): { boot: string; recorder: string } | null {
  const manifest = chrome.runtime.getManifest();
  let boot: string | null = null;
  let recorder: string | null = null;
  for (const entry of manifest.content_scripts ?? []) {
    if (!(entry.matches ?? []).some((m) => m.includes('peel-it.invalid'))) continue;
    const js = (entry.js ?? [])[0];
    if (!js) continue;
    if ((entry as { world?: string }).world === 'MAIN') recorder = js;
    else boot = js;
  }
  return boot !== null && recorder !== null ? { boot, recorder } : null;
}

async function loadJob(jobId: string): Promise<CaptureJob | null> {
  const stored = await chrome.storage.session.get(jobStorageKey(jobId));
  const record = stored[jobStorageKey(jobId)] as StoredJobRecord | undefined;
  if (!record || isCaptureStub(record)) return null;
  return record;
}

function newToken(): string {
  return `peel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function handleDeepStart(jobId: string): Promise<DeepStartStopResponse> {
  try {
    const job = await loadJob(jobId);
    if (!job) return { ok: false, error: 'That capture is no longer in this session.' };
    if (await anyArm()) {
      return { ok: false, error: 'A Deep Watch is already running. Stop it first.' };
    }
    const jobUrl = job.evidence.captureFacts.url;
    const tabs = await chrome.tabs.query({});
    const tab =
      tabs.find((t) => t.active && t.url === jobUrl) ??
      tabs.find((t) => t.url === jobUrl);
    if (!tab || tab.id === undefined) {
      return { ok: false, error: 'Open the captured page in a tab first, then start the watch.' };
    }
    const paths = deepScriptPaths();
    if (!paths) return { ok: false, error: 'Deep Watch scripts are missing from this build.' };
    const originPattern = `${new URL(jobUrl).origin}/*`;
    const arm: DeepArm = {
      jobId,
      tabId: tab.id,
      token: newToken(),
      startedAt: new Date().toISOString(),
      reloaded: true,
    };
    await chrome.storage.session.set({ [deepArmKey(tab.id)]: arm });
    baselineByTab.delete(String(tab.id));
    try {
      await chrome.scripting.unregisterContentScripts({ ids: [DEEP_BOOT_ID, DEEP_RECORDER_ID] });
    } catch {
      // Nothing was registered: fine.
    }
    await chrome.scripting.registerContentScripts([
      {
        id: DEEP_BOOT_ID,
        js: [paths.boot],
        matches: [originPattern],
        runAt: 'document_start',
        world: 'ISOLATED',
        persistAcrossSessions: false,
      },
      {
        id: DEEP_RECORDER_ID,
        js: [paths.recorder],
        matches: [originPattern],
        runAt: 'document_start',
        world: 'MAIN',
        persistAcrossSessions: false,
      },
    ]);
    // v0.7.0 RACE FIX: the load listener is registered BEFORE the
    // reload. Registered after, a fast page could finish loading in
    // between, the 'complete' event was missed, and the interaction
    // watch only began after the 15 s fallback - anything the user did
    // in that window was lost without a word.
    let loadDone: () => void = () => undefined;
    const loaded = new Promise<void>((resolve) => {
      loadDone = resolve;
    });
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      loadDone();
    }, 15000);
    const listener = (tabId: number, info: chrome.tabs.TabChangeInfo): void => {
      if (tabId === tab.id && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        loadDone();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    await chrome.tabs.reload(tab.id);
    // Begin the interaction watch once the reload settles. The wait
    // is best-effort: if the load event never reaches us, begin
    // anyway after a grace period - a late begin still records the
    // interaction half, and the coverage note says what happened.
    const begin = async (): Promise<void> => {
      const fresh = await loadJob(jobId);
      if (!fresh) return;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          await chrome.tabs.sendMessage(tab.id!, {
            type: 'peel:deep-begin',
            jobId,
            token: arm.token,
            rootId: fresh.evidence.domDigest.root?.id ?? null,
            rect: fresh.evidence.captureFacts.selection.rect,
          });
          return;
        } catch {
          // Content script not listening yet (document_idle comes a
          // beat after 'complete' on some pages): retry briefly.
          await new Promise((r) => setTimeout(r, 300));
        }
      }
    };
    await loaded;
    await begin();
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Deep Watch could not start.' };
  }
}

async function handleDeepStop(jobId: string): Promise<DeepStartStopResponse> {
  try {
    const arm = await anyArm();
    if (!arm || arm.jobId !== jobId) {
      return { ok: false, error: 'No Deep Watch is running for this capture.' };
    }
    const job = await loadJob(jobId);
    if (!job) return { ok: false, error: 'That capture is no longer in this session.' };

    let endResponse: DeepEndResponse | null = null;
    try {
      endResponse = (await chrome.tabs.sendMessage(arm.tabId, {
        type: 'peel:deep-end',
        token: arm.token,
      })) as DeepEndResponse;
    } catch {
      endResponse = null; // tab closed or navigated: baseline-only harvest
    }

    const childIds: string[] = [];
    const collectIds = (node: CaptureJob['evidence']['domDigest']['root']): void => {
      if (node === null) return;
      if (node.id !== null) childIds.push(node.id);
      for (const child of node.children) collectIds(child);
    };
    collectIds(job.evidence.domDigest.root);
    const tokens = componentTokens({
      rootId: job.evidence.domDigest.root?.id ?? null,
      rootClasses: job.evidence.domDigest.root?.classes ?? [],
      childIds,
      note: job.evidence.note,
    });
    // Endpoint-aware relevance, precision-first (v0.5.4): trusted
    // hosts are (a) origins the page was OBSERVED calling during the
    // static capture and (b) the host named in a found
    // suggestion-endpoint recipe's excerpt. Matching is hostname
    // EXACT, never substring: v0.5.3's substring tokens over
    // bundle-extracted origins matched ads and telemetry hosts and
    // produced five false "matched" calls in the second live audit.
    const relevantHosts: string[] = [];
    for (const origin of job.evidence.networkSummary.apiOrigins) {
      try {
        relevantHosts.push(new URL(origin).hostname.toLowerCase());
      } catch {
        // Not a URL: skip.
      }
    }
    const report = job.evidence.recipeReport;
    const endpointRow = report?.results.find(
      (r) => r.recipeId === 'component:suggestion-endpoint' && r.status === 'found',
    );
    if (endpointRow?.excerpt) {
      const urlMatch = /https?:\/\/[A-Za-z0-9.-]+/.exec(endpointRow.excerpt);
      if (urlMatch) {
        try {
          relevantHosts.push(new URL(urlMatch[0]).hostname.toLowerCase());
        } catch {
          // Excerpt URL unparsable: skip.
        }
      }
    }

    const armStartMs = Date.parse(arm.startedAt);
    const baseline = [...(baselineByTab.get(String(arm.tabId))?.values() ?? [])].map(
      ({ method, url, status, seen }) => ({
        method,
        url,
        status,
        // Wall-clock approximation of the recorder's performance
        // clock: the arm was created moments before the reload that
        // started the page's clock. Good to a few hundred ms, which
        // is all the table claims.
        atMs: Number.isFinite(armStartMs) ? Math.max(0, seen - armStartMs) : 0,
      }),
    );
    const raw = (endResponse?.rawRecords ?? []) as RawDeepRecord[];
    const shaped = shapeDeepRecords({
      raw,
      baseline,
      tokens,
      relevantHosts,
      pageUrl: job.evidence.captureFacts.url,
      interactionTimesMs:
        (endResponse?.interactions as RawInteractionLog | null)?.interactionTimesMs ?? [],
      capped: false,
    });
    const interactions = summarizeInteractions(
      (endResponse?.interactions as RawInteractionLog | null) ?? {
        clicksInComponent: 0,
        clicksElsewhere: 0,
        inputsInComponent: 0,
        mutationCount: 0,
        textChanges: [],
        componentHtmlBefore: null,
        componentHtmlAfter: null,
      },
    );
    const harvested = endResponse !== null && endResponse.ok;
    const deepWatch: DeepWatch = {
      startedAt: arm.startedAt,
      endedAt: new Date().toISOString(),
      instrumentedChannels: isWebRequestAvailable()
        ? ['fetch', 'xhr', 'websocket', 'geolocation', 'webrequest']
        : ['fetch', 'xhr', 'websocket', 'geolocation'], // webRequest API unavailable in this browser profile (see v0.5.1 guard)
      coveredPageLoad: arm.reloaded && harvested,
      coverageNote: harvested
        ? 'Deep Watch was armed before a page reload, so load-time and interaction-time calls are both in scope. Page-world records (fetch, XHR, WebSocket, geolocation) are page-grade observations; the webRequest rows are extension-grade. Absence of a call means it did not pass through an instrumented channel during the watch window - it is not proof the page never makes it.'
        : 'The page-side harvest was unavailable (the tab closed or navigated before Stop). Only the extension-grade webRequest baseline survived; treat page-world channels as unobserved for this watch.',
      calls: shaped.calls,
      events: shaped.events,
      interactions,
      totals: shaped.totals,
    };
    job.evidence = { ...job.evidence, deepWatch };
    const { markdown, fileName } = generateMagicMd(job.evidence);
    job.markdown = markdown;
    job.mdFileName = fileName;
    await chrome.storage.session.set({ [jobStorageKey(jobId)]: job });
    baselineByTab.delete(String(arm.tabId));
    await chrome.storage.session.remove(deepArmKey(arm.tabId));
    try {
      await chrome.scripting.unregisterContentScripts({ ids: [DEEP_BOOT_ID, DEEP_RECORDER_ID] });
    } catch {
      // Already unregistered: fine.
    }
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Deep Watch could not stop cleanly.' };
  }
}

async function handleDeepTokenRequest(
  sender: chrome.runtime.MessageSender,
): Promise<DeepTokenResponse> {
  if (sender.tab?.id === undefined) return { token: null };
  const arm = await armForTab(sender.tab.id);
  return { token: arm ? arm.token : null };
}

// -- Message routing ----------------------------------------------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // v0.8: the side panel's Peel button is a fourth door to the same
  // toggle the toolbar icon, Alt+L and the context menu use.
  if (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'peel:panel-start' &&
    (sender.tab === undefined || (sender.url ?? '').startsWith(chrome.runtime.getURL('')))
  ) {
    const mode = (message as { mode?: string }).mode ?? 'peel';
    void (async () => {
      const tab = await activeTab();
      if (tab?.id !== undefined) captureMode.set(tab.id, mode);
      await toggleOverlayOnActiveTab();
    })();
    return false;
  }
  if ((message as { type?: unknown } | null)?.type === 'peel:open-settings') {
    void chrome.runtime.openOptionsPage();
    return false;
  }
  if (isCaptureScreenshotMessage(message)) {
    void handleScreenshot(sender).then(sendResponse);
    return true;
  }
  if (isRunRecipesMessage(message)) {
    void handleRunRecipes(
      message.scriptUrls,
      message.pageOrigin,
      message.componentTokens ?? [],
      message.inlineScripts ?? [],
    ).then(sendResponse);
    return true;
  }
  const netType = (message as { type?: unknown; target?: unknown } | null)?.type;
  if ((message as { target?: unknown } | null)?.target === 'offscreen') return false;
  if (netType === 'peel:net-open') {
    void openNetworkOnActiveTab().then(sendResponse);
    return true;
  }
  if (netType === 'peel:net-state') {
    sendResponse({ meta: sender.tab?.id !== undefined ? activeNetSession(sender.tab.id) : null });
    return false;
  }
  if (netType === 'peel:net-start') {
    const m = message as { options: NetOptions; title?: string };
    const tab = sender.tab;
    if (tab?.id === undefined) {
      sendResponse({ ok: false, error: 'No tab.' });
      return false;
    }
    void startNetSession(tab.id, m.options, { url: tab.url ?? '', title: m.title ?? tab.title ?? '' }).then((r) => {
      sendResponse(r);
      if (r.ok) void openPanel(tab.id);
    });
    return true;
  }
  if (netType === 'peel:net-mark') {
    const m = message as { tabId?: number; note?: string };
    void (async () => {
      const tabId = m.tabId ?? sender.tab?.id ?? (await activeTab())?.id;
      sendResponse({ ok: tabId !== undefined ? await markBug(tabId, m.note ?? '') : false });
    })();
    return true;
  }
  if (netType === 'peel:session-start' && sender.id === chrome.runtime.id && (sender.url ?? '').startsWith(chrome.runtime.getURL(''))) {
    // Extension pages (panel, onboarding playground, tests) start a
    // recorder session on a tab directly, without the in-page card.
    const m = message as { tabId?: number; options: NetOptions };
    void (async () => {
      const tab = m.tabId !== undefined ? await chrome.tabs.get(m.tabId) : await activeTab();
      if (tab?.id === undefined) {
        sendResponse({ ok: false, error: 'No tab.' });
        return;
      }
      const r = await startNetSession(tab.id, m.options, { url: tab.url ?? '', title: tab.title ?? '' });
      if (r.ok && !m.options.reload) await chrome.tabs.sendMessage(tab.id, { type: 'peel:net-mount', meta: r.meta }).catch(() => undefined);
      sendResponse(r);
    })();
    return true;
  }
  if (netType === 'peel:net-mark-note') {
    const m = message as { note?: string };
    void (async () => {
      const tabId = sender.tab?.id ?? (await activeTab())?.id;
      sendResponse({ ok: tabId !== undefined ? await noteLastMark(tabId, m.note ?? '') : false });
    })();
    return true;
  }
  if (netType === 'peel:design-open') {
    void openDesignOnActiveTab().then(sendResponse);
    return true;
  }
  if (netType === 'peel:design-prior' && sender.tab !== undefined) {
    const m = message as { host?: string };
    void designPrior(String(m.host ?? '')).then((samples) => sendResponse({ samples }));
    return true;
  }
  if (netType === 'peel:design-shots' && sender.tab !== undefined) {
    const m = message as { shots: { name: string; rect: { x: number; y: number; w: number; h: number } }[]; dpr: number };
    void designShots(sender.tab.windowId, m.shots ?? [], m.dpr || 1).then((files) => sendResponse({ files }));
    return true;
  }
  if (netType === 'peel:design-save' && sender.tab !== undefined) {
    const m = message as { tokens: TokenSet; files: { name: string; text?: string; dataUrl?: string }[]; sample?: unknown };
    void saveDesign(m.tokens, m.files, m.sample).then((r) => {
      sendResponse(r);
      if (r.ok) void openPanel(sender.tab?.id);
    });
    return true;
  }
  if (netType === 'peel:session-open') {
    // Panel / command: open the prompt card for a recorder mode on the active tab.
    const m = message as { mode?: string };
    void openNetworkOnActiveTab(m.mode ?? 'network').then(sendResponse);
    return true;
  }
  if (netType === 'peel:net-stop') {
    const m = message as { tabId?: number };
    const run = async (): Promise<void> => {
      const tabId = m.tabId ?? sender.tab?.id ?? (await activeTab())?.id;
      if (tabId !== undefined) await stopNetSession(tabId, 'stopped');
      sendResponse({ ok: true });
    };
    void run();
    return true;
  }
  if (isFetchCssMessage(message)) {
    void handleFetchCss(message.urls).then(sendResponse);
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
    void handleSaveCapture(message.job, sender.tab?.id).then(sendResponse);
    return true;
  }
  if (isDeepStartMessage(message)) {
    void handleDeepStart(message.jobId).then(sendResponse);
    return true;
  }
  if (isDeepStopMessage(message)) {
    void handleDeepStop(message.jobId).then(sendResponse);
    return true;
  }
  if (isDeepTokenRequestMessage(message)) {
    void handleDeepTokenRequest(sender).then(sendResponse);
    return true;
  }
  return false;
});
