import { describe, expect, it } from 'vitest';
import { ago, groupBySite, showChips, tidy, type FeedItem } from '../src/sidepanel/feed-model';

const DAY = 24 * 3600 * 1000;
const item = (n: number, patch: Partial<FeedItem> = {}): FeedItem => ({ key: `capture:${n}`, kind: 'capture', site: 'a.test', title: `t${n}`, line: '', at: 1_000_000_000 - n * 1000, state: 'ready', thumb: {}, sig: '', ...patch });

describe('feed', () => {
  it('keeps pins on top, 20 recent, the rest archived', () => {
    const items = Array.from({ length: 25 }, (_, i) => item(i));
    const t = tidy(items, { pins: ['capture:24'], archived: [] }, 1_000_000_000);
    expect(t.pinned.map((i) => i.key)).toEqual(['capture:24']);
    expect(t.recent).toHaveLength(20);
    expect(t.archive).toHaveLength(4);
  });
  it('archives items older than 7 days but never live work', () => {
    const now = 100 * DAY;
    const t = tidy([item(1, { at: now - 8 * DAY }), item(2, { at: now - 8 * DAY, state: 'live' })], { pins: [], archived: [] }, now);
    expect(t.archive.map((i) => i.key)).toEqual(['capture:1']);
    expect(t.recent.map((i) => i.key)).toEqual(['capture:2']);
  });
  it('groups consecutive items by site', () => {
    const g = groupBySite([item(1), item(2), item(3, { site: 'b.test' }), item(4)]);
    expect(g.map((x) => `${x.site}:${x.items.length}`)).toEqual(['a.test:2', 'b.test:1', 'a.test:1']);
  });
  it('shows type chips only for long feeds', () => {
    expect(showChips(10)).toBe(false);
    expect(showChips(11)).toBe(true);
  });
  it('writes short times', () => {
    expect(ago(1000, 1000 + 10_000)).toBe('now');
    expect(ago(0, 5 * 60_000)).toBe('5m');
    expect(ago(0, 3 * 3600_000)).toBe('3h');
  });
});
