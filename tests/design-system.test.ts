import { describe, expect, it } from 'vitest';
import { buildTokens, clusterColors, contrast, parseColor, spacingBase, toDesignMd, toSkillMd, toTokensJson, toTailwindPreset, type StyleSample } from '../src/design-system/build';

const sample: StyleSample = {
  text: { 'rgb(17, 17, 17)': 5000, 'rgb(110, 110, 115)': 1200, 'rgb(0, 102, 255)': 300 },
  bg: { 'rgb(255, 255, 255)': 2_000_000, 'rgb(247, 247, 249)': 400_000, 'rgb(0, 102, 255)': 20_000, 'rgb(255, 255, 254)': 5000, 'rgba(0, 0, 0, 0)': 99 },
  border: { 'rgb(229, 229, 234)': 40 },
  type: {
    'Inter, sans-serif|16px|400|24px|normal|p': 4000,
    'Inter, sans-serif|48px|700|56px|-0.5px|h1': 40,
    'Inter, sans-serif|24px|600|32px|normal|h2': 120,
    'Inter, sans-serif|13px|600|16px|normal|span': 300,
  },
  radius: { '8px': 20, '12px': 10, '9999px': 6 },
  shadow: { 'rgba(0, 0, 0, 0.1) 0px 1px 3px 0px': 10 },
  space: { '8px': 50, '16px': 80, '24px': 30, '32px': 12, '4px': 20 },
  motion: { '200ms|ease-out': 9 },
  vars: { '--brand': '#0066ff' },
  components: [
    { kind: 'button', bg: 'rgb(0, 102, 255)', text: 'rgb(255, 255, 255)', border: 'none', radius: '8px', padding: '10px 16px', height: '40px', font: '13px|600', shadow: 'none' },
  ],
  page: { url: 'https://acme.test/', title: 'Acme | Home', width: 1280, height: 4000, elements: 900, framework: ['React'] },
};

describe('design system', () => {
  it('parses and clusters colours', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('rgba(1, 2, 3, 0.5)')?.a).toBe(0.5);
    const c = clusterColors(sample.bg);
    expect(c[0]?.hex).toBe('#ffffff');
    expect(c.find((x) => x.hex === '#fffffe')).toBeUndefined();
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
  });
  it('finds the spacing grid', () => {
    expect(spacingBase([8, 16, 24, 32])).toBe(8);
    expect(spacingBase([4, 8, 12, 20])).toBe(4);
  });
  it('builds roles, type levels and components', () => {
    const t = buildTokens(sample);
    expect(t.name).toBe('Acme');
    expect(t.mode).toBe('light');
    expect(t.colors['primary']).toBe('#0066ff');
    expect(t.colors['on-primary']).toBe('#ffffff');
    expect(t.colors['background']).toBe('#ffffff');
    expect(t.colors['on-background']).toBe('#111111');
    expect(t.typography['body-md']?.fontSize).toBe('16px');
    expect(t.typography['body-md']?.lineHeight).toBe('1.5');
    expect(Object.keys(t.typography).some((k) => k.startsWith('display'))).toBe(true);
    expect(t.rounded['full']).toBe('9999px');
    expect(t.spacingBase).toBe(8);
    expect(t.components['button-primary']?.['backgroundColor']).toBe('{colors.primary}');
    expect(t.components['button-primary']?.['rounded']).toBe('{rounded.sm}');
  });
  it('writes a spec-shaped DESIGN.md and companions', () => {
    const t = buildTokens(sample);
    const md = toDesignMd(t, '2026-12-09T00:00:00Z');
    expect(md.startsWith('---\nversion: alpha\nname: Acme\n')).toBe(true);
    expect(md).toContain('  primary: "#0066ff"');
    const order = ['## Overview', '## Colors', '## Typography', '## Layout', '## Elevation & Depth', '## Shapes', '## Motion', '## Components', "## Do's and Don'ts"];
    const idx = order.map((h) => md.indexOf(h));
    expect(idx.every((i) => i > 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(toSkillMd(t)).toContain('name: acme-design-system');
    expect(JSON.parse(toTokensJson(t)).color.primary.$value).toBe('#0066ff');
    expect(toTailwindPreset(t)).toContain('module.exports');
  });
});
