import { describe, expect, it } from 'vitest';
import { buildTokens, isUaFormType, spacingBase, toDesignMd, toSkillMd, type StyleSample } from '../src/design-system/build';
import { isPeelUi, leaksOwnUi, markOverlayClosed, overlayOpen } from '../src/shared/own-ui';
import { parseFrame } from '../src/analysis/causes';

// A page that leaks every browser default the v1.0 review found.
const leaky: StyleSample = {
  text: { 'rgb(20, 20, 20)': 6000, 'rgb(100, 100, 100)': 900 },
  bg: { 'rgb(255, 255, 255)': 3_000_000, 'rgb(254, 254, 254)': 200_000, 'rgb(220, 38, 38)': 9000 },
  border: { 'rgb(118, 118, 118)': 12 },
  type: {
    'Georgia, serif|17px|400|normal|normal|p': 5000,
    'Georgia, serif|34px|700|normal|normal|h1': 60,
    'Arial|13.3px|400|normal|normal|input': 400,
    'Arial|13.3px|400|normal|normal|button': 200,
  },
  radius: { '6px': 8 },
  shadow: {},
  space: { '6px': 30, '10px': 25, '14px': 20, '20px': 12, '9px': 10 },
  motion: {},
  vars: {},
  components: [
    { kind: 'button', bg: 'rgb(220, 38, 38)', text: 'rgb(255, 255, 255)', border: 'none', radius: '6px', padding: '10px 20px', height: '40px', font: '17px|400', shadow: 'none' },
    { kind: 'input', bg: 'rgb(255, 255, 255)', text: 'rgb(20, 20, 20)', border: '2px inset rgb(118, 118, 118)', radius: '0px', padding: '1px 2px', height: '21px', font: '13.3px|400', shadow: 'none' },
  ],
  page: { url: 'https://blog.test/', title: 'Field Notes', width: 1280, height: 3000, elements: 400, framework: [] },
};

describe('phase 1: honest DESIGN.md', () => {
  const t = buildTokens(leaky);
  const md = toDesignMd(t, '2026-12-09T00:00:00Z');

  it('drops browser-default form fonts', () => {
    expect(isUaFormType('Arial|13.3px|400|normal|normal|input')).toBe(true);
    expect(isUaFormType('Inter|13.3px|400|normal|normal|span')).toBe(false);
    expect(Object.values(t.typography).some((l) => l.fontFamily === 'Arial')).toBe(false);
    expect(md).not.toMatch(/13\.3px/);
  });
  it('drops browser-default padding', () => {
    expect(t.components['input']?.['padding']).toBeUndefined();
    expect(md).not.toContain('1px 2px');
  });
  it('claims a grid only at 80% fit', () => {
    expect(spacingBase([6, 10, 14, 20, 9])).toBe(0);
    expect(t.spacingBase).toBe(0);
    expect(md).toContain('irregular');
    expect(md).not.toMatch(/on the \d+px grid/);
    expect(toSkillMd(t)).not.toMatch(/multiples of 0px/);
  });
  it('does not invent a surface identical to the background', () => {
    expect(t.colors['surface']).toBeUndefined();
  });
  it('writes "normal" instead of a guessed 1.2 line height', () => {
    expect(Object.values(t.typography).every((l) => l.lineHeight === 'normal')).toBe(true);
    expect(md).not.toContain('1.2');
  });
  it('matches the golden file', async () => {
    await expect(md).toMatchFileSnapshot('./golden/design-leaky.md');
  });
});

describe('phase 1: our own UI never reaches a file', () => {
  it('recognises every Peel It host', () => {
    class FakeEl {
      constructor(public id: string, public parent: FakeEl | null = null) {}
      closest(sel: string): FakeEl | null {
        const prefix = /\^="([^"]+)"/.exec(sel)?.[1] ?? '';
        for (let e: FakeEl | null = this; e; e = e.parent) if (e.id.startsWith(prefix)) return e;
        return null;
      }
    }
    (globalThis as { Element?: unknown }).Element = FakeEl;
    const host = new FakeEl('peel-it-overlay-host');
    const t = (e: FakeEl): EventTarget => e as unknown as EventTarget;
    expect(isPeelUi(t(new FakeEl('x', host)))).toBe(true);
    expect(isPeelUi(t(new FakeEl('peel-it-net-host')))).toBe(true);
    expect(isPeelUi(t(new FakeEl('site')))).toBe(false);
    expect(isPeelUi(null)).toBe(false);
  });
  it('pauses while the overlay is open and just after it closes', () => {
    const open = { getElementById: (id: string) => (id === 'peel-it-overlay-host' ? {} : null) } as unknown as Document;
    const closed = { getElementById: () => null } as unknown as Document;
    expect(overlayOpen(open, 0)).toBe(true);
    markOverlayClosed(1000);
    expect(overlayOpen(closed, 1200)).toBe(true);
    expect(overlayOpen(closed, 1500)).toBe(false);
  });
  it('flags leaked ids in text', () => {
    expect(leaksOwnUi('Clicked #peel-it-overlay-host')).toBe(true);
    expect(leaksOwnUi('Clicked button#buy')).toBe(false);
  });
});

describe('phase 1: stack frames', () => {
  it('parses Chrome frames', () => {
    expect(parseFrame('loadCart (https://shop.test/app.js:10:3)')).toEqual({ fn: 'loadCart', file: '/app.js' });
    expect(parseFrame('https://shop.test/app.js:10:3')).toEqual({ fn: '', file: '/app.js' });
  });
});
