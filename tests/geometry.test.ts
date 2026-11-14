import { describe, expect, it } from 'vitest';
import {
  clampRectToViewport,
  formatSizeLabel,
  normalizeRect,
} from '../src/content/geometry';

describe('normalizeRect', () => {
  it('handles a down-right drag', () => {
    expect(normalizeRect({ x: 10, y: 20 }, { x: 110, y: 80 })).toEqual({
      x: 10,
      y: 20,
      width: 100,
      height: 60,
    });
  });

  it('handles an up-left drag (reversed corners)', () => {
    expect(normalizeRect({ x: 110, y: 80 }, { x: 10, y: 20 })).toEqual({
      x: 10,
      y: 20,
      width: 100,
      height: 60,
    });
  });

  it('handles mixed-direction drags', () => {
    expect(normalizeRect({ x: 100, y: 10 }, { x: 20, y: 90 })).toEqual({
      x: 20,
      y: 10,
      width: 80,
      height: 80,
    });
    expect(normalizeRect({ x: 20, y: 90 }, { x: 100, y: 10 })).toEqual({
      x: 20,
      y: 10,
      width: 80,
      height: 80,
    });
  });

  it('yields a zero-size rect for a click without movement', () => {
    expect(normalizeRect({ x: 50, y: 50 }, { x: 50, y: 50 })).toEqual({
      x: 50,
      y: 50,
      width: 0,
      height: 0,
    });
  });

  it('never yields negative width or height in any direction', () => {
    const corners = [
      { x: 0, y: 0 },
      { x: 300, y: 0 },
      { x: 0, y: 200 },
      { x: 300, y: 200 },
    ];
    for (const a of corners) {
      for (const b of corners) {
        const rect = normalizeRect(a, b);
        expect(rect.width).toBeGreaterThanOrEqual(0);
        expect(rect.height).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe('clampRectToViewport', () => {
  it('leaves a fully-inside rect unchanged', () => {
    const rect = { x: 10, y: 10, width: 100, height: 50 };
    expect(clampRectToViewport(rect, 800, 600)).toEqual(rect);
  });

  it('pulls a rect overflowing the right/bottom edges back inside', () => {
    expect(
      clampRectToViewport({ x: 750, y: 580, width: 100, height: 50 }, 800, 600),
    ).toEqual({ x: 700, y: 550, width: 100, height: 50 });
  });

  it('pulls a rect with a negative origin back to the corner', () => {
    expect(
      clampRectToViewport({ x: -20, y: -30, width: 100, height: 50 }, 800, 600),
    ).toEqual({ x: 0, y: 0, width: 100, height: 50 });
  });

  it('shrinks a rect larger than the viewport to fit', () => {
    expect(
      clampRectToViewport({ x: 0, y: 0, width: 1200, height: 900 }, 800, 600),
    ).toEqual({ x: 0, y: 0, width: 800, height: 600 });
  });

  it('the result is always fully inside the viewport', () => {
    const cases = [
      { x: -500, y: 700, width: 2000, height: 40 },
      { x: 799, y: 599, width: 2, height: 2 },
      { x: 0, y: 0, width: 0, height: 0 },
    ];
    for (const rect of cases) {
      const out = clampRectToViewport(rect, 800, 600);
      expect(out.x).toBeGreaterThanOrEqual(0);
      expect(out.y).toBeGreaterThanOrEqual(0);
      expect(out.x + out.width).toBeLessThanOrEqual(800);
      expect(out.y + out.height).toBeLessThanOrEqual(600);
    }
  });
});

describe('formatSizeLabel', () => {
  it('formats whole-pixel sizes', () => {
    expect(formatSizeLabel({ x: 0, y: 0, width: 640, height: 360 })).toBe(
      '640 × 360 px',
    );
  });

  it('rounds fractional CSS pixels', () => {
    expect(formatSizeLabel({ x: 0, y: 0, width: 640.4, height: 359.6 })).toBe(
      '640 × 360 px',
    );
  });

  it('formats a zero-size selection', () => {
    expect(formatSizeLabel({ x: 5, y: 5, width: 0, height: 0 })).toBe(
      '0 × 0 px',
    );
  });
});
