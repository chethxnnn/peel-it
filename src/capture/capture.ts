import type { Rect } from '../content/geometry';
import type {
  CaptureFacts,
  CaptureJob,
  Evidence,
  SelectionKind,
} from '../shared/evidence';
import type {
  CaptureScreenshotResponse,
  RunRecipesResponse,
  SaveCaptureResponse,
} from '../shared/messages';
import {
  isCaptureScreenshotResponseShape,
  isRunRecipesResponseShape,
  isSaveCaptureResponseShape,
} from '../shared/messages';
import { assembleEvidence } from './assemble';
import { buildDomDigest } from './dom-digest';
import { classifyIntent } from './intent';
import { measureSelection } from './measure';
import {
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
}

/** The overlay hides itself for the screenshot and returns after. */
export interface CaptureHooks {
  hideForScreenshot: () => Promise<void>;
  restoreAfterScreenshot: () => void;
}

export interface CaptureOutcome {
  jobId: string;
  evidence: Evidence;
  /** The one line the card shows when the pipeline finishes. */
  statusLine: string;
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
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(rect.width * dpr));
  canvas.height = Math.max(1, Math.round(rect.height * dpr));
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('Canvas 2d context unavailable.');
  context.drawImage(
    image,
    rect.x * dpr,
    rect.y * dpr,
    rect.width * dpr,
    rect.height * dpr,
    0,
    0,
    canvas.width,
    canvas.height,
  );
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
      elementTag: null,
      elementLabel: null,
    },
  };

  // C2 + C3 + C4: measurements, digest, Visual Spec, style summary.
  let measured: ReturnType<typeof measureSelection> | null = null;
  try {
    measured = measureSelection(rect);
  } catch {
    warnings.push('Measurement pass failed; the Visual Spec is empty for this capture.');
  }
  let digest: ReturnType<typeof buildDomDigest> | null = null;
  try {
    digest = buildDomDigest(rect);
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

  // C1: screenshot. The overlay hides so the crop shows the page as
  // the user saw it, not the dim and the card.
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
      screenshotDataUrl = await cropToSelection(
        shot.dataUrl,
        rect,
        window.devicePixelRatio,
      );
    } finally {
      hooks.restoreAfterScreenshot();
    }
  } catch {
    warnings.push('Screenshot failed; the capture has no image.');
  }

  // C8: recipe pass in the worker over the external script bundles.
  const scriptUrls = [
    ...new Set(
      (scriptInventory?.resources ?? [])
        .filter((r) => r.kind === 'script')
        .map((r) => r.url),
    ),
  ];
  let recipeReport: Evidence['recipeReport'] = null;
  try {
    const recipes = await sendToWorker<RunRecipesResponse>(
      {
        type: 'peel:run-recipes',
        scriptUrls,
        pageOrigin: window.location.origin,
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
    },
    styleSummary,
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
  let saveResponse: SaveCaptureResponse | null = null;
  try {
    const save = await sendToWorker<SaveCaptureResponse>(
      { type: 'peel:save-capture', job },
      isSaveCaptureResponseShape,
    );
    saveResponse = save;
    saved = save.ok;
    if (!save.ok) {
      warnings.push(`Save failed: ${save.error ?? 'unknown error'}`);
      evidence.warnings = warnings;
    }
  } catch {
    warnings.push('Save failed: the service worker did not answer.');
    evidence.warnings = warnings;
  }

  const externalScripts = scriptUrls.length;
  const codeUnreadable =
    externalScripts > 0 &&
    (recipeReport === null || recipeReport.filesFetched.length === 0);
  const mdSaved = saved && saveResponse?.mdFileName != null;
  let statusLine: string;
  if (!saved) {
    statusLine = 'Capture finished but could not be saved - see the side panel in a later step.';
  } else if (mdSaved && (codeUnreadable || warnings.length > 0)) {
    statusLine = 'Captured - partial MD saved.';
  } else if (mdSaved) {
    statusLine = 'Captured - MD file saved.';
  } else if (codeUnreadable) {
    // MD generation failed in the worker (its response carried no
    // file name): fall back to the Step 2 evidence wording so the
    // card never claims an MD that does not exist.
    statusLine = "Could not read this page's code - partial capture saved.";
  } else if (warnings.length > 0) {
    statusLine = 'Captured - partial evidence saved.';
  } else {
    statusLine = 'Captured - evidence saved.';
  }

  return { jobId, evidence, statusLine };
}
