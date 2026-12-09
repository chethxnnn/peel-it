import { toHar, toOpenApi, toPlaywright, toPostman, toTypes } from '../analysis/exports';
import { renderDebugMd } from '../netmode/render-debug';
import { networkMdFileName, renderNetworkMd } from '../netmode/render';
import { rawEntries } from '../netmode/raw';
import { zip, type ZipEntry } from '../shared/zip';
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

interface Part {
  name: string;
  data: string | Uint8Array;
  type: string;
  primary: boolean;
}

/** The zip's files, main MD first, plus a START-HERE note that says what is what. */
export function bundleEntries(parts: Part[]): ZipEntry[] {
  const sorted = [...parts].sort((a, b) => Number(b.primary) - Number(a.primary));
  const main = sorted[0];
  const top = sorted.filter((p) => !p.name.includes('/')).map((p) => p.name);
  const note = [
    '# Start here',
    '',
    main ? `Give your AI **${main.name}** first: it is the whole story in one file. Or use Copy for AI in the Peel It panel.` : '',
    '',
    ...top.filter((n) => n !== main?.name).map((n) => `- ${n}`),
    sorted.some((p) => p.name.startsWith('evidence/')) ? '- evidence/: raw calls (HAR, JSON), OpenAPI, TypeScript types, Postman, Playwright repro and screenshots' : '',
  ].filter((l, i, a) => !(l === '' && a[i - 1] === ''));
  return [{ name: 'START-HERE.md', data: `${note.join('\n')}\n` }, ...sorted.map((p) => ({ name: p.name, data: p.data }))];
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
      const md = 'text/markdown;charset=utf-8';
      const base = networkMdFileName(meta).replace(/\.md$/, '');
      // v1.2: everything a stop produces goes into ONE download. Several
      // files meant several "allow download" prompts; now it is one file
      // when there is one, and one zip (main MD at the top) when there are more.
      const parts: Part[] = [];
      let evidence = false;
      if (mode === 'raw') {
        parts.push(...rawEntries(bundle).map((e) => ({ name: e.name, data: e.data, type: '', primary: e.name === 'network.md' })));
        evidence = true;
      } else {
        const peels = m.peels ?? [];
        if (mode === 'combined' || peels.length > 0) {
          const master = base.replace(/^peel-[a-z]+-/, 'peel-master-');
          parts.push({ name: `${master}.md`, data: renderMasterMd(bundle, peels), type: md, primary: mode === 'combined' });
        }
        if (mode === 'debug' || mode === 'combined') {
          const report = base.replace(/^peel-(debug|combined)-/, 'peel-bug-report-');
          if (mode === 'debug') parts.push({ name: `${report}.md`, data: renderDebugMd(bundle), type: md, primary: true });
          // Screenshots, the repro test, HAR and JSON travel with the report.
          parts.push(...rawEntries(bundle).map((e) => ({ name: `evidence/${e.name}`, data: e.data, type: '', primary: false })));
          evidence = true;
        }
        if (mode === 'network') {
          if (mdLength === 'short' || mdLength === 'both')
            parts.push({ name: `${base}.md`, data: renderNetworkMd(bundle, { length: 'short' }), type: md, primary: true });
          if (mdLength === 'full' || mdLength === 'both')
            parts.push({ name: mdLength === 'both' ? `${base}-full.md` : `${base}.md`, data: renderNetworkMd(bundle), type: md, primary: mdLength === 'full' });
        }
        if (extras.has('raw') && !evidence) {
          parts.push(...rawEntries(bundle).map((e) => ({ name: `evidence/${e.name}`, data: e.data, type: '', primary: false })));
          evidence = true;
        }
        // The evidence folder already holds these; only add them when it is not there.
        if (!evidence) {
          if (extras.has('har')) parts.push({ name: `${base}.har`, data: toHar(meta, data.calls), type: 'application/json', primary: false });
          if (extras.has('openapi')) parts.push({ name: `${base}-openapi.json`, data: toOpenApi(meta, data.calls), type: 'application/json', primary: false });
          if (extras.has('types')) parts.push({ name: `${base}-types.ts`, data: toTypes(meta, data.calls), type: 'text/plain', primary: false });
          if (extras.has('postman')) parts.push({ name: `${base}-postman.json`, data: toPostman(meta, data.calls), type: 'application/json', primary: false });
          if (extras.has('repro'))
            parts.push({ name: `${base}-repro.spec.ts`, data: toPlaywright(meta, data.interactions, meta.marks ?? []), type: 'text/plain', primary: false });
        }
      }
      const files: ExportFile[] = [];
      const only = parts.length === 1 ? parts[0] : undefined;
      if (only !== undefined) {
        files.push(blobFile(only.data as BlobPart, only.type || 'application/octet-stream', only.name.replace(/^evidence\//, ''), true));
      } else if (parts.length > 1) {
        const entries = bundleEntries(parts);
        files.push(blobFile(zip(entries, new Date(meta.endedAt ?? meta.startedAt)) as BlobPart, 'application/zip', `${base}.zip`, true));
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
