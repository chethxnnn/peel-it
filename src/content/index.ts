import {
  isDeepBeginMessage,
  isDeepEndMessage,
  isToggleOverlayMessage,
  type DeepEndResponse,
} from '../shared/messages';
import { beginWatch, endWatch } from '../deep/watch-ui';
import { PeelOverlay } from './overlay';
import { runDesignScan } from '../design-system/run';
import { endScanner, isScanning, mountScanner, showNetPrompt, updateScanner, type PromptDefaults } from '../netmode/scanner';
import type { NetOptions, NetSessionMeta, SessionMode } from '../netmode/types';

/**
 * Content-script entry (injected on <all_urls> per the manifest).
 * Owns the single overlay instance for this page: the toggle message
 * creates it if absent and dismisses it if present, so the toolbar
 * action, the Alt+L command and the context menu all behave the same.
 *
 * Phase 2: it also hosts the Deep Watch controller - the worker's
 * deep-begin starts the interaction recording and the on-page chip,
 * deep-end harvests the page-world recorder and hands everything
 * back for shaping in the worker.
 */

let overlay: PeelOverlay | null = null;

function toggleOverlay(): void {
  if (overlay) {
    overlay.destroy(); // onDismiss clears the reference
    return;
  }
  overlay = new PeelOverlay();
  overlay.onDismiss = () => {
    overlay = null;
  };
  overlay.mount();
}

// -- Network mode (v0.9.0) ---------------------------------------------

function requestStop(): void {
  void chrome.runtime.sendMessage({ type: 'peel:net-stop' }).catch(() => undefined);
}

function openNetPrompt(mode: SessionMode = 'network', defaults: PromptDefaults = {}): void {
  if (overlay) overlay.destroy();
  if (isScanning()) return;
  showNetPrompt(async (options: NetOptions) => {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'peel:net-start',
        options,
        title: document.title,
      })) as { ok: boolean; error?: string; meta?: NetSessionMeta } | undefined;
      if (!res?.ok || !res.meta) return res?.error ?? 'Peel It could not start recording.';
      // On reload the page is replaced; the new page mounts the scanner
      // itself when it asks the worker for its state.
      if (!options.reload) mountScanner(res.meta, requestStop, false);
      return null;
    } catch {
      return 'The extension did not answer. Reload the page and try again.';
    }
  }, mode, defaults);
}

// A page that loads while a session runs on its tab (reload, link,
// form post) picks the scanner straight back up.
void chrome.runtime
  .sendMessage({ type: 'peel:net-state' })
  .then((res: unknown) => {
    const meta = (res as { meta?: NetSessionMeta | null } | undefined)?.meta;
    if (meta && meta.status === 'recording' && window.top === window) mountScanner(meta, requestStop, true);
  })
  .catch(() => undefined);

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  const type = (message as { type?: unknown } | null)?.type;
  if (window.top !== window && typeof type === 'string' && type.startsWith('peel:net')) return undefined;
  if (type === 'peel:net-prompt') {
    const m = message as { mode?: SessionMode; defaults?: PromptDefaults };
    openNetPrompt(m.mode ?? 'network', m.defaults ?? {});
    sendResponse({ ok: true });
    return undefined;
  }
  if (type === 'peel:design-scan') {
    if (overlay) overlay.destroy();
    void runDesignScan().then(sendResponse);
    return true;
  }
  if (type === 'peel:net-mount') {
    const m = message as { meta: NetSessionMeta };
    mountScanner(m.meta, requestStop, false);
    sendResponse({ ok: true });
    return undefined;
  }
  if (type === 'peel:net-tick') {
    const m = message as { counts: NetSessionMeta['counts']; recent: string[] };
    updateScanner(m.counts, m.recent);
    return undefined;
  }
  if (type === 'peel:net-scan-end') {
    void endScanner().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (isToggleOverlayMessage(message)) {
    toggleOverlay();
    return undefined;
  }
  if (isDeepBeginMessage(message)) {
    beginWatch({
      jobId: message.jobId,
      token: message.token,
      rootId: message.rootId,
      rect: message.rect,
      onStopRequest: (jobId) => {
        void chrome.runtime
          .sendMessage({ type: 'peel:deep-stop', jobId })
          .catch(() => undefined);
      },
    });
    sendResponse({ ok: true });
    return undefined;
  }
  if (isDeepEndMessage(message)) {
    void endWatch(message.token).then((result) => {
      const response: DeepEndResponse = {
        ok: true,
        rawRecords: result.rawRecords,
        interactions: result.interactions,
        componentFound: result.componentFound,
      };
      sendResponse(response);
    });
    return true; // async response
  }
  return undefined;
});
