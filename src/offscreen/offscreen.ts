import { renderNetworkMd, networkMdFileName } from '../netmode/render';
import { loadSession } from '../netmode/store';
import type { NetSessionMeta } from '../netmode/types';

/**
 * Offscreen exporter (v0.9.0). A service worker cannot make Blob URLs,
 * and a data: URL of a large Network capture is too big to hand to the
 * downloads API. This page reads the session from IndexedDB, renders
 * the Network MD and returns a Blob URL the worker downloads.
 */

const urls: string[] = [];

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  const m = message as { target?: string; type?: string; meta?: NetSessionMeta };
  if (m?.target !== 'offscreen' || m.type !== 'peel:net-export' || !m.meta) return undefined;
  const meta = m.meta;
  void (async () => {
    try {
      const data = await loadSession(meta.id);
      const md = renderNetworkMd({ meta, ...data });
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      urls.push(url);
      // Old URLs are released once newer exports exist.
      while (urls.length > 4) URL.revokeObjectURL(urls.shift() as string);
      sendResponse({ ok: true, url, fileName: networkMdFileName(meta), bytes: blob.size });
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  })();
  return true;
});
