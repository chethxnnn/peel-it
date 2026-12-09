import { toHar, toOpenApi, toPlaywright, toPostman, toTypes } from '../analysis/exports';
import { renderDebugMd } from '../netmode/render-debug';
import { networkMdFileName, renderNetworkMd } from '../netmode/render';
import { rawZip } from '../netmode/raw';
import { renderMasterMd, type LinkedPeel } from '../analysis/master';
import { loadSession } from '../netmode/store';
import type { NetSessionMeta } from '../netmode/types';
import type { ExtraFile, MdLength } from '../shared/settings';

/**
 * Offscreen exporter (v0.9.0, v1.0 multi-file). A service worker cannot
 * make Blob URLs, and a data: URL of a large capture is too big for the
 * downloads API. This page reads the session from IndexedDB, renders
 * every file the mode and the user's Settings call for, and returns Blob
 * URLs the worker hands to deliver().
 */

const urls: string[] = [];

export interface ExportFile {
  url: string;
  fileName: string;
  bytes: number;
  /** The main file of the export (shown in the panel). */
  primary: boolean;
}

function blobFile(data: BlobPart, type: string, fileName: string, primary = false): ExportFile {
  const blob = new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  urls.push(url);
  return { url, fileName, bytes: blob.size, primary };
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  const m = message as { target?: string; type?: string; meta?: NetSessionMeta; mdLength?: MdLength; extras?: ExtraFile[]; peels?: LinkedPeel[] };
  if (m?.target !== 'offscreen' || m.type !== 'peel:net-export' || !m.meta) return undefined;
  const meta = m.meta;
  const mdLength = m.mdLength ?? 'full';
  const extras = new Set(m.extras ?? []);
  void (async () => {
    try {
      const data = await loadSession(meta.id);
      const bundle = { meta, ...data };
      const mode = meta.options.mode ?? 'network';
      const files: ExportFile[] = [];
      const md = 'text/markdown;charset=utf-8';
      const base = networkMdFileName(meta).replace(/\.md$/, '');
      if (mode === 'raw') {
        files.push(blobFile(rawZip(bundle) as BlobPart, 'application/zip', `${base}.zip`, true));
      } else {
        const peels = m.peels ?? [];
        if (mode === 'combined' || peels.length > 0) {
          const master = base.replace(/^peel-[a-z]+-/, 'peel-master-');
          files.push(blobFile(renderMasterMd(bundle, peels), md, `${master}.md`, mode === 'combined'));
        }
        if (mode === 'debug' || mode === 'combined') {
          const report = base.replace(/^peel-(debug|combined)-/, 'peel-bug-report-');
          if (mode === 'debug') files.push(blobFile(renderDebugMd(bundle), md, `${report}.md`, true));
          // Screenshots, the repro test, HAR and JSON travel with the report.
          if (!extras.has('raw')) files.push(blobFile(rawZip(bundle) as BlobPart, 'application/zip', `${report}-evidence.zip`));
        }
        if (mode === 'network') {
          if (mdLength === 'short' || mdLength === 'both')
            files.push(blobFile(renderNetworkMd(bundle, { length: 'short' }), md, `${base}.md`, true));
          if (mdLength === 'full' || mdLength === 'both')
            files.push(blobFile(renderNetworkMd(bundle), md, mdLength === 'both' ? `${base}-full.md` : `${base}.md`, mdLength === 'full'));
        }
        if (extras.has('har')) files.push(blobFile(toHar(meta, data.calls), 'application/json', `${base}.har`));
        if (extras.has('openapi')) files.push(blobFile(toOpenApi(meta, data.calls), 'application/json', `${base}-openapi.json`));
        if (extras.has('types')) files.push(blobFile(toTypes(meta, data.calls), 'text/plain', `${base}-types.ts`));
        if (extras.has('postman')) files.push(blobFile(toPostman(meta, data.calls), 'application/json', `${base}-postman.json`));
        if (extras.has('repro'))
          files.push(blobFile(toPlaywright(meta, data.interactions, meta.marks ?? []), 'text/plain', `${base}-repro.spec.ts`));
        if (extras.has('raw')) files.push(blobFile(rawZip(bundle) as BlobPart, 'application/zip', `${base}-raw.zip`));
      }
      // Old URLs are released once plenty of newer exports exist.
      while (urls.length > 40) URL.revokeObjectURL(urls.shift() as string);
      const primary = files.find((f) => f.primary) ?? files[0];
      sendResponse({ ok: true, files, url: primary?.url, fileName: primary?.fileName, bytes: primary?.bytes ?? 0 });
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  })();
  return true;
});
