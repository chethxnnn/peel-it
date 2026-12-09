import { describe, expect, it } from 'vitest';
import { buildTokens, compareTokens, darkRoles, mergeSamples, toCssVars, toDesignMd, type StyleSample } from '../src/design-system/build';

const page = (url: string, extra: Partial<StyleSample> = {}): StyleSample => ({
  text: { 'rgb(17, 17, 17)': 5000 },
  bg: { 'rgb(255, 255, 255)': 2_000_000 },
  border: {},
  type: { 'Inter|16px|400|24px|normal|p': 4000, 'Inter|32px|700|40px|normal|h1': 50 },
  radius: { '8px': 10 },
  shadow: {},
  space: { '8px': 40, '16px': 40 },
  motion: {},
  vars: { '--bg': '#ffffff', '--fg': '#111111' },
  components: [{ kind: 'button', bg: 'rgb(0, 102, 255)', text: 'rgb(255, 255, 255)', border: 'none', radius: '8px', padding: '10px 16px', height: '40px', font: '16px|400', shadow: 'none', states: { hover: { 'background-color': 'rgb(0, 80, 220)' }, focus: { 'box-shadow': '0 0 0 3px rgb(0, 102, 255)' } } }],
  page: { url, title: 'Acme', width: 1280, height: 2000, elements: 100, framework: [] },
  ...extra,
});

describe('phase 4: design', () => {
  it('merges pages of one site', () => {
    const m = mergeSamples([page('https://a.test/'), page('https://a.test/pricing', { space: { '24px': 30 } })]);
    expect(m.pages).toEqual(['https://a.test/', 'https://a.test/pricing']);
    expect(m.space['24px']).toBe(30);
    expect(m.page.elements).toBe(200);
    const t = buildTokens(m);
    expect(t.pages).toHaveLength(2);
    expect(toDesignMd(t, '2026-12-09')).toContain('measured across 2 pages');
  });
  it('finds dark values through custom properties', () => {
    const d = darkRoles({ background: '#ffffff', 'on-background': '#111111' }, { '--bg': '#ffffff', '--fg': '#111111' }, { '--bg': '#0b0b0c', '--fg': '#f2f2f2' });
    expect(d).toEqual({ background: '#0b0b0c', 'on-background': '#f2f2f2' });
    const t = buildTokens(page('https://a.test/', { dark: { '--bg': '#0b0b0c', '--fg': '#f2f2f2' } }));
    expect(t.colorsDark?.['background']).toBe('#0b0b0c');
    expect(toDesignMd(t, '2026-12-09')).toContain('### Dark mode');
    expect(toCssVars(t)).toContain('@media (prefers-color-scheme: dark)');
  });
  it('writes state variants as their own components', () => {
    const t = buildTokens(page('https://a.test/'));
    expect(t.components['button-primary-hover']?.['backgroundColor']).toBe('#0050dc');
    expect(t.components['button-primary-focus']?.['boxShadow']).toContain('3px');
  });
  it('scores a rebuild part by part', () => {
    const src = buildTokens(page('https://a.test/'));
    expect(compareTokens(src, src).score).toBe(100);
    const off = buildTokens(page('http://localhost:3000/', { type: { 'Arial|15px|400|22px|normal|p': 4000 }, radius: { '4px': 10 } }));
    const res = compareTokens(src, off);
    expect(res.score).toBeLessThan(80);
    expect(res.parts.find((p) => p.name === 'Typography')?.note).toContain('Inter');
  });
});
