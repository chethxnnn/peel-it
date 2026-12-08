import type { Rect } from '../content/geometry';
import type {
  CaptureFacts,
  CaptureJob,
  Evidence,
  SelectionKind,
} from '../shared/evidence';
import type {
  CaptureScreenshotResponse,
  JobAckResponse,
  RunRecipesResponse,
  SaveCaptureResponse,
} from '../shared/messages';
import {
  isCaptureScreenshotResponseShape,
  isJobAckResponseShape,
  isRunRecipesResponseShape,
  isSaveCaptureResponseShape,
} from '../shared/messages';
import { assembleEvidence } from './assemble';
import { elementDescriptor } from '../content/pick';
import { componentTokens } from '../deep/shape';
import { buildDomDigest } from './dom-digest';
import { classifyIntent } from './intent';
import { measureSelection } from './measure';
import { collectDesignDetail } from './design-detail';
import {
  collectInlineScripts,
  collectFetchableScriptUrls,
  collectNetworkSummary,
  collectScriptInventory,
  collectStorageHints,
} from './page-collect';
import { summarizeStyles } from './style-summary';
import { buildVisualSpec } from './visual-spec';

/**
 * The capture orchestrator (pipeline steps C1-C9 minus the worker's
 * half of C8). Runs in the content script at Go time:
 *
 *   C2 measures + DOM digest     (measure.ts, dom-digest.ts)
 *   C3 Visual Spec               (visual-spec.ts, pure)
 *   C4 style summary             (style-summary.ts, pure)
 *   C5 script inventory          (page-collect.ts)
 *   C6 network summary           (page-collect.ts)
 *   C7 storage hints             (page-collect.ts)
 *   C1 screenshot crop           (worker photographs the tab; the
 *                                 crop happens here on a canvas)
 *   C8 recipe pass               (service worker fetches + searches)
 *   C9 assembly + persistence    (assemble.ts; the worker stores the
 *                                 job in chrome.storage.session and,
 *                                 since Step 3, generates the Magic MD
 *                                 and downloads it with the Evidence
 *                                 Pack: evidence.json + the screenshot)
 *
 * Every stage is guarded: a stage that fails records a warning and
 * the pipeline continues with what it has. Partial evidence is kept
 * and labelled partial - it is never silently presented as complete.
 * All page-derived data is extracted synchronously or awaited here,
 * so closing the tab after Go cannot lose the capture.
 */

export interface CaptureRequest {
  rect: Rect;
  note: string;
  kind: SelectionKind;
  /**
   * Element-pick mode (v0.6.0): the exact element the user picked.
   * When present, the DOM digest roots at this element instead of
   * deriving a root from the rectangle. Never serialised: it is a
   * live in-page reference consumed synchronously by the pipeline.
   */
  rootElement?: Element | null;
}

/**
 * Screenshot hooks. The overlay dismisses itself at Go, before the
 * pipeline starts, so there is nothing left to hide: hideForScreenshot
 * only needs to yield frames until the removal has painted, and
 * restoreAfterScreenshot has nothing to restore. The hooks stay in
 * the contract so the pipeline never assumes a UI exists.
 */
export interface CaptureHooks {
  hideForScreenshot: () => Promise<void>;
  restoreAfterScreenshot: () => void;
}

export interface CaptureOutcome {
  jobId: string;
  evidence: Evidence;
}

function newJobId(): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `job-${Date.now().toString(36)}-${random}`;
}

async function sendToWorker<T>(message: unknown, guard: (v: unknown) => v is T): Promise<T> {
  const response: unknown = await chrome.runtime.sendMessage(message);
  if (!guard(response)) {
    throw new Error('Unexpected response from the service worker.');
  }
  return response;
}

async function cropToSelection(
  fullDataUrl: string,
  rect: Rect,
  dpr: number,
): Promise<string> {
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Screenshot image failed to decode.'));
    image.src = fullDataUrl;
  });
  // v0.9.0: scale from the real screenshot size, not devicePixelRatio
  // alone - page zoom and emulated viewports make the two disagree,
  // and the crop then landed off-target.
  const scale = image.naturalWidth > 0 ? image.naturalWidth / window.innerWidth : dpr;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(rect.width * scale));
  canvas.height = Math.max(1, Math.round(rect.height * scale));
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('Canvas 2d context unavailable.');
  context.drawImage(
    image,
    rect.x * scale,
    rect.y * scale,
    rect.width * scale,
    rect.height * scale,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  return canvas.toDataURL('image/png');
}

function nextFrames(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

function decodeImage(dataUrl: string): Promise<HTMLImageElement> {
  const image = new Image();
  return new Promise((resolve, reject) => {
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Screenshot image failed to decode.'));
    image.src = dataUrl;
  });
}

/**
 * v0.9.0 (gap 5): a selection taller than the viewport (or partly
 * scrolled out of it) is photographed in viewport-sized slices while
 * the page scrolls, and the slices are stitched onto one canvas. The
 * first slice reuses the shot already taken; captureVisibleTab is
 * rate-limited to about two calls a second, hence the pause.
 */
async function captureStitched(rect: Rect, dpr: number, firstShot: string): Promise<string> {
  const startX = window.scrollX;
  const startY = window.scrollY;
  const pageTop = rect.y + startY;
  const vh = window.innerHeight;
  const height = Math.max(1, Math.round(rect.height));
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('Canvas 2d context unavailable.');
  let scale = 0;
  let covered = 0;
  let shot: string | null = null;
  let guard = 0;
  try {
    // If the top of the selection is already in view, use the first
    // shot as slice one.
    if (rect.y >= 0) shot = firstShot;
    while (covered < height && guard++ < 40) {
      if (shot === null) {
        window.scrollTo({ left: startX, top: pageTop + covered, behavior: 'instant' as ScrollBehavior });
        await nextFrames();
        await new Promise((r) => setTimeout(r, 620));
        const res = (await chrome.runtime.sendMessage({ type: 'peel:capture-screenshot' })) as
          | CaptureScreenshotResponse
          | undefined;
        if (!res?.ok || res.dataUrl === null) throw new Error(res?.error ?? 'Screenshot failed.');
        shot = res.dataUrl;
      }
      const image = await decodeImage(shot);
      shot = null;
      if (scale === 0) {
        scale = image.naturalWidth > 0 ? image.naturalWidth / window.innerWidth : dpr;
        canvas.width = Math.max(1, Math.round(rect.width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
      }
      const viewTop = pageTop - window.scrollY;
      const sliceY = viewTop + covered;
      const avail = Math.min(vh - sliceY, height - covered);
      if (avail <= 0 || sliceY < -1) break;
      ctx.drawImage(
        image,
        rect.x * scale,
        sliceY * scale,
        rect.width * scale,
        avail * scale,
        0,
        covered * scale,
        rect.width * scale,
        avail * scale,
      );
      covered += avail;
    }
  } finally {
    window.scrollTo({ left: startX, top: startY, behavior: 'instant' as ScrollBehavior });
  }
  return canvas.toDataURL('image/png');
}

export async function runCapture(
  request: CaptureRequest,
  hooks: CaptureHooks,
): Promise<CaptureOutcome> {
  const warnings: string[] = [];
  const jobId = newJobId();
  const capturedAt = new Date().toISOString();
  const rect = request.rect;

  const facts: CaptureFacts = {
    url: window.location.href,
    title: document.title,
    capturedAt,
    language: document.documentElement.lang !== '' ? document.documentElement.lang : null,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    devicePixelRatio: window.devicePixelRatio,
    selection: {
      kind: request.kind,
      rect,
      elementTag:
        request.rootElement != null
          ? request.rootElement.tagName.toLowerCase()
          : null,
      elementLabel:
        request.rootElement != null
          ? elementDescriptor({
              tag: request.rootElement.tagName,
              id: request.rootElement.id,
              classes: [...request.rootElement.classList],
              text: '',
            })
          : null,
    },
  };

  // C2 + C3 + C4: measurements, digest, Visual Spec, style summary.
  let measured: ReturnType<typeof measureSelection> | null = null;
  try {
    measured = measureSelection(rect, request.rootElement ?? null);
  } catch {
    warnings.push('Measurement pass failed; the Visual Spec is empty for this capture.');
  }
  let digest: ReturnType<typeof buildDomDigest> | null = null;
  try {
    digest = buildDomDigest(rect, request.rootElement ?? undefined);
  } catch {
    warnings.push('DOM digest failed for this region.');
  }
  const visualSpec =
    measured !== null
      ? buildVisualSpec({
          selection: rect,
          viewport: facts.viewport,
          elements: measured.elements,
          totalIntersecting: measured.totalIntersecting,
          context: measured.context,
        })
      : '';
  const styleSummary = summarizeStyles(measured?.elements ?? []);

  // v0.9.0: design detail (layout rules, states, pseudo-elements,
  // variables, font sources) over the same measured nodes.
  let designDetail: Evidence['designDetail'] = null;
  if (measured !== null) {
    try {
      designDetail = await collectDesignDetail(measured.nodes, async (urls) => {
        const res = (await chrome.runtime.sendMessage({ type: 'peel:fetch-css', urls })) as
          | { ok: boolean; sheets: { url: string; text: string }[] }
          | undefined;
        return res?.sheets ?? [];
      });
      const w = measured.walk;
      if (w.shadowRoots > 0 || w.frames > 0 || w.blockedFrames > 0) {
        designDetail.composedNote =
          `Captured through ${w.shadowRoots} open shadow root${w.shadowRoots === 1 ? '' : 's'} and ${w.frames} same-origin frame${w.frames === 1 ? '' : 's'}` +
          (w.blockedFrames > 0 ? `; ${w.blockedFrames} cross-origin frame${w.blockedFrames === 1 ? '' : 's'} could not be read (browser security boundary)` : '') +
          '.';
      }
    } catch {
      warnings.push('Design-detail pass failed; layout rules and states are missing.');
    }
  }

  // C5 + C6 + C7: page-level collectors.
  let scriptInventory: ReturnType<typeof collectScriptInventory> | null = null;
  try {
    scriptInventory = collectScriptInventory();
  } catch {
    warnings.push('Script inventory failed.');
  }
  let networkSummary: ReturnType<typeof collectNetworkSummary> | null = null;
  try {
    networkSummary = collectNetworkSummary();
  } catch {
    warnings.push('Network summary failed.');
  }
  let storageHints: ReturnType<typeof collectStorageHints> | null = null;
  try {
    storageHints = collectStorageHints();
  } catch {
    warnings.push('Storage hints failed.');
  }

  // C1: screenshot. The overlay dismissed itself at Go, so the crop
  // shows the page exactly as the user saw it.
  let screenshotDataUrl: string | null = null;
  try {
    await hooks.hideForScreenshot();
    try {
      const shot = await sendToWorker<CaptureScreenshotResponse>(
        { type: 'peel:capture-screenshot' },
        isCaptureScreenshotResponseShape,
      );
      if (!shot.ok || shot.dataUrl === null) {
        throw new Error(shot.error ?? 'Screenshot failed.');
      }
      const tall = rect.y < 0 || rect.y + rect.height > window.innerHeight + 1;
      if (tall) {
        screenshotDataUrl = await captureStitched(rect, window.devicePixelRatio, shot.dataUrl);
        warnings.push(
          `Tall selection (${Math.round(rect.height)} px): the screenshot was stitched from scrolled frames; sticky headers may repeat in it.`,
        );
      } else {
        screenshotDataUrl = await cropToSelection(
          shot.dataUrl,
          rect,
          window.devicePixelRatio,
        );
      }
    } finally {
      hooks.restoreAfterScreenshot();
    }
  } catch {
    warnings.push('Screenshot failed; the capture has no image.');
  }

  // v0.7.0 ORDER FIX: the job-started message also asks the worker to
  // open the side panel, and an opening panel narrows the viewport and
  // reflows the page. Sent before measurement (as it was), the rect the
  // user drew no longer matched the page that got measured and
  // photographed. It now goes out only after the page-side evidence
  // and the screenshot are frozen.
  //
  // Tell the worker the capture has started: it writes a
  // stub record so the side panel can show its single "Writing your
  // MD file..." line from the moment Go was pressed. This is a panel
  // nicety only - if it fails, the capture proceeds regardless.
  try {
    await sendToWorker<JobAckResponse>(
      {
        type: 'peel:job-started',
        jobId,
        url: facts.url,
        title: facts.title,
        note: request.note,
        startedAt: capturedAt,
      },
      isJobAckResponseShape,
    );
  } catch {
    // The panel simply will not show the writing line for this job.
  }

  // C8: recipe pass in the worker over the external script bundles.
  let scriptUrls: string[] = [];
  try {
    scriptUrls = collectFetchableScriptUrls();
  } catch {
    warnings.push('Script URL collection failed; the recipe pass searched nothing.');
  }
  let recipeReport: Evidence['recipeReport'] = null;
  try {
    const childIds: string[] = [];
    const collectIds = (node: import('../shared/evidence').DomDigestNode | null): void => {
      if (node === null) return;
      if (node.id !== null) childIds.push(node.id);
      for (const child of node.children) collectIds(child);
    };
    collectIds(digest?.root ?? null);
    const recipes = await sendToWorker<RunRecipesResponse>(
      {
        type: 'peel:run-recipes',
        scriptUrls,
        pageOrigin: window.location.origin,
        inlineScripts: (() => {
          try {
            return collectInlineScripts();
          } catch {
            return [];
          }
        })(),
        componentTokens: componentTokens({
          rootId: digest?.root?.id ?? null,
          rootClasses: digest?.root?.classes ?? [],
          childIds,
          note: request.note,
        }),
      },
      isRunRecipesResponseShape,
    );
    if (recipes.ok) {
      recipeReport = recipes.report;
      for (const failed of recipes.report.failedFiles) {
        warnings.push(
          `Bundle not fetched (${failed.reason}): ${failed.url}`,
        );
      }
    } else {
      warnings.push(`Recipe pass failed: ${recipes.error}`);
    }
  } catch {
    warnings.push('Recipe pass failed: the service worker did not answer.');
  }

  // C9: assembly, then persistence + harness downloads via the worker.
  const evidence = assembleEvidence({
    jobId,
    note: request.note,
    intentProfile: classifyIntent(request.note),
    captureFacts: facts,
    visualSpec,
    domDigest: digest ?? {
      root: null,
      rendered: '(no DOM root could be isolated for this region)',
      elementCount: 0,
      relatedCount: 0,
    },
    styleSummary,
    designDetail,
    scriptInventory: scriptInventory ?? {
      resources: [],
      inlineScriptCount: 0,
      inlineFingerprints: [],
    },
    networkSummary: networkSummary ?? {
      entries: [],
      totalRequestsSeen: 0,
      apiOrigins: [],
      note: 'Network summary unavailable for this capture.',
    },
    storageHints: storageHints ?? {
      localStorageKeys: [],
      sessionStorageKeys: [],
      detectedMarkers: [],
    },
    recipeReport,
    warnings,
  });

  // The markdown fields start null; the worker generates the Magic
  // MD at save time and stores it inside the job record (Step 3).
  const job: CaptureJob = {
    id: jobId,
    evidence,
    screenshotDataUrl,
    markdown: null,
    mdFileName: null,
  };
  let saved = false;
  let saveError: string | null = null;
  try {
    const save = await sendToWorker<SaveCaptureResponse>(
      { type: 'peel:save-capture', job },
      isSaveCaptureResponseShape,
    );
    saved = save.ok;
    if (!save.ok) {
      saveError = save.error ?? 'unknown error';
    }
  } catch {
    saveError = 'the service worker did not answer';
  }
  if (!saved) {
    warnings.push(`Save failed: ${saveError ?? 'unknown error'}.`);
    evidence.warnings = warnings;
    // Mark the stub failed so the panel lists this attempt honestly
    // instead of showing a writing line that never resolves. If the
    // worker is unreachable this fails too, and nothing more can be
    // recorded - the panel then derives Interrupted from the stale
    // stub, which is also the truth.
    try {
      await sendToWorker<JobAckResponse>(
        { type: 'peel:job-failed', jobId, error: saveError ?? 'unknown error' },
        isJobAckResponseShape,
      );
    } catch {
      // Nothing further can be recorded about this failure.
    }
  }

  // There is deliberately no status line to return: the overlay
  // dismissed itself at Go, and the side panel is the only surface
  // that reports progress and results.
  return { jobId, evidence };
}
