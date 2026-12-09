import { loadSettings, type Settings } from './settings';

/**
 * Where files go (v1.0). Every automatic download goes through
 * deliver(), so the user's Settings decide: download straight away,
 * ask where to save, or keep the file in the panel only. Buttons the
 * user presses in the panel call deliver(..., { explicit: true }),
 * which always downloads (the click is the request).
 */

export interface NameContext {
  site: string;
  component?: string;
  mode: string;
  date?: Date;
}

/** Characters Windows, macOS and Chrome's downloads API all accept. */
export function safeSegment(text: string, max = 60, keepSpaces = false): string {
  const cleaned = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, keepSpaces ? ' ' : '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  const cut = cleaned.slice(0, max).replace(/[-.]+$/g, '');
  return cut.length > 0 ? cut : 'file';
}

export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || 'page';
  } catch {
    return 'page';
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Fill the file-name pattern (pure). Empty tokens collapse cleanly. */
export function buildFileName(pattern: string, ctx: NameContext, ext: string): string {
  const d = ctx.date ?? new Date();
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const base = (pattern.trim() || '{site}_{mode}_{date}')
    .replace(/\{site\}/g, ctx.site)
    .replace(/\{component\}/g, ctx.component ?? '')
    .replace(/\{mode\}/g, ctx.mode)
    .replace(/\{date\}/g, date)
    .replace(/\{time\}/g, time)
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${safeSegment(base, 120)}.${ext.replace(/^\./, '')}`;
}

/** Join the folder setting and a file name into a downloads path (pure). */
export function buildPath(folder: string, site: string, fileName: string): string {
  const parts = folder
    .replace(/\{site\}/g, site)
    .split(/[\\/]+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p !== '.' && p !== '..')
    .map((p) => safeSegment(p, 60, true));
  return [...parts, fileName].join('/');
}

export interface DeliverOptions {
  /** The user pressed a download button: always download. */
  explicit?: boolean;
  /** Site for the folder; defaults to the first segment of the name. */
  site?: string;
  settings?: Settings;
}

export interface DeliverResult {
  delivered: 'downloaded' | 'asked' | 'kept';
  path: string;
}

/**
 * Hand a file (data: or blob: URL) to Chrome's downloads, honouring the
 * delivery setting. Returns what happened so the caller can tell the
 * panel ("kept in panel" vs "downloaded").
 */
export async function deliver(url: string, fileName: string, opts: DeliverOptions = {}): Promise<DeliverResult> {
  const s = opts.settings ?? (await loadSettings());
  const path = buildPath(s.folder, opts.site ?? 'page', fileName);
  if (!opts.explicit && s.delivery === 'panel') return { delivered: 'kept', path };
  const saveAs = !opts.explicit && s.delivery === 'ask';
  await chrome.downloads.download({ url, filename: path, saveAs, conflictAction: 'uniquify' });
  return { delivered: saveAs ? 'asked' : 'downloaded', path };
}

export function textDataUrl(text: string, mime = 'text/markdown'): string {
  return `data:${mime};charset=utf-8,${encodeURIComponent(text)}`;
}
