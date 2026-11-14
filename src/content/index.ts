import {
  isDeepBeginMessage,
  isDeepEndMessage,
  isToggleOverlayMessage,
  type DeepEndResponse,
} from '../shared/messages';
import { beginWatch, endWatch } from '../deep/watch-ui';
import { PeelOverlay } from './overlay';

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

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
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
