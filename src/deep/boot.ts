/**
 * Peel It Deep Watch boot script - ISOLATED world, document_start.
 *
 * Registered dynamically (and only) for a tab whose Deep Watch is
 * armed. Its single job is token delivery: ask the service worker
 * for this tab's arm token, then hand it to the MAIN-world recorder
 * over the shared DOM (a data attribute) and a postMessage. Without
 * an arm the worker answers null and this script does nothing.
 *
 * The same flow serves both entries into a watch: the armed reload
 * (this script is registered before the reload, so it runs at
 * document_start) and the live arm on an already-loaded page (the
 * worker executes it directly).
 */

async function deliverToken(): Promise<void> {
  try {
    const response: unknown = await chrome.runtime.sendMessage({
      type: 'peel:deep-token-request',
    });
    if (
      typeof response !== 'object' ||
      response === null ||
      typeof (response as { token?: unknown }).token !== 'string'
    ) {
      return;
    }
    const token = (response as { token: string }).token;
    if (document.documentElement) {
      document.documentElement.dataset.peelToken = token;
    }
    window.postMessage({ type: 'peel:deep-set-token', token }, '*');
  } catch {
    // No arm for this tab (or the worker is asleep): stay silent.
  }
}

void deliverToken();
