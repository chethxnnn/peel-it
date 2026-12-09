/**
 * The panel feed (v1.1), pure part. One timeline for every kind of result:
 * component captures, recordings and design systems. The DOM side lives in
 * feed.ts; this file decides order, grouping and tidying, and is tested.
 */

export type FeedKind = 'capture' | 'recording' | 'design';
export type FeedState = 'working' | 'live' | 'ready' | 'partial' | 'failed';

export interface FeedItem {
  /** Unique across kinds: "<kind>:<id>". */
  key: string;
  kind: FeedKind;
  site: string;
  title: string;
  /** One line: what came out ("Bug report · 2 errors", "12 colours · Inter"). */
  line: string;
  /** Epoch ms. */
  at: number;
  state: FeedState;
  /** Small visual: an <img> data URL, swatch colours, or nothing (icon by kind). */
  thumb: { img?: string; swatches?: string[] };
  /** Changes when the item's content changes, so an open detail page can refresh. */
  sig: string;
}

export interface FeedPrefs {
  pins: string[];
  /** Items the person archived by hand. */
  archived: string[];
}

export const KEEP_RECENT = 20;
export const KEEP_DAYS = 7;
export const CHIPS_AFTER = 10;

export interface TidyFeed {
  pinned: FeedItem[];
  recent: FeedItem[];
  archive: FeedItem[];
}

/**
 * Auto-tidy: pins first; then the newest 20 from the last 7 days; everything
 * else goes to the Archive (still there, one tap away). Work in progress is
 * never archived.
 */
export function tidy(items: FeedItem[], prefs: FeedPrefs, now: number): TidyFeed {
  const sorted = [...items].sort((a, b) => b.at - a.at);
  const pinned = sorted.filter((i) => prefs.pins.includes(i.key));
  const rest = sorted.filter((i) => !prefs.pins.includes(i.key));
  const recent: FeedItem[] = [];
  const archive: FeedItem[] = [];
  const maxAge = KEEP_DAYS * 24 * 60 * 60 * 1000;
  for (const i of rest) {
    const busy = i.state === 'working' || i.state === 'live';
    const old = now - i.at > maxAge;
    if (busy || (!prefs.archived.includes(i.key) && !old && recent.length < KEEP_RECENT)) recent.push(i);
    else archive.push(i);
  }
  return { pinned, recent, archive };
}

/** Consecutive items from the same site share one small header. */
export function groupBySite(items: FeedItem[]): { site: string; items: FeedItem[] }[] {
  const out: { site: string; items: FeedItem[] }[] = [];
  for (const i of items) {
    const last = out[out.length - 1];
    if (last && last.site === i.site) last.items.push(i);
    else out.push({ site: i.site, items: [i] });
  }
  return out;
}

export type FeedFilter = 'all' | FeedKind;

export function filterItems(items: FeedItem[], f: FeedFilter): FeedItem[] {
  return f === 'all' ? items : items.filter((i) => i.kind === f);
}

/** Type chips appear once the feed is long enough to need them. */
export function showChips(total: number): boolean {
  return total > CHIPS_AFTER;
}

/** "now", "4m", "2h", "Tue", "3 Dec" - short enough for a 56px row. */
export function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = new Date(at);
  if (now - at < 6 * 24 * 3600 * 1000) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
