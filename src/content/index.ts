import { isToggleOverlayMessage } from '../shared/messages';
import { PeelOverlay } from './overlay';

/**
 * Content-script entry (injected on <all_urls> per the manifest).
 * Owns the single overlay instance for this page: the toggle message
 * creates it if absent and dismisses it if present, so the toolbar
 * action, the Alt+L command and the context menu all behave the same.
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

chrome.runtime.onMessage.addListener((message: unknown) => {
  if (isToggleOverlayMessage(message)) {
    toggleOverlay();
  }
});
