import { describe, expect, it } from 'vitest';
import {
  buildVisualSpec,
  colorToHex,
  type MeasuredElement,
} from '../src/capture/visual-spec';

function el(partial: Partial<MeasuredElement>): MeasuredElement {
  return {
    tag: 'div',
    id: null,
    classes: [],
    text: '',
    rect: { x: 0, y: 0, width: 100, height: 20 },
    depth: 3,
    fontFamily: 'Inter',
    fontSizePx: 16,
    fontWeight: 400,
    color: 'rgb(17, 24, 39)',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    display: 'block',
    borderRadius: '0px',
    boxShadow: 'none',
    paddingPx: [0, 0, 0, 0],
    interactive: false,
    cursor: 'auto',
    href: null,
    inputType: null,
    placeholder: null,
    disabled: false,
    sprite: null,
    ...partial,
  };
}

const heading = el({
  tag: 'h2',
  text: 'Pricing plans',
  rect: { x: 40, y: 40, width: 300, height: 32 },
  fontSizePx: 24,
  fontWeight: 700,
});
const button = el({
  tag: 'button',
  text: 'Add to Cart',
  rect: { x: 40, y: 96, width: 140, height: 44 },
  fontWeight: 600,
  color: 'rgb(255, 255, 255)',
  backgroundColor: 'rgb(0, 113, 227)',
  borderRadius: '8px',
  paddingPx: [10, 16, 10, 16],
  interactive: true,
  cursor: 'pointer',
});
const search = el({
  tag: 'input',
  rect: { x: 200, y: 96, width: 220, height: 44 },
  inputType: 'search',
  placeholder: 'Search products',
  interactive: true,
  cursor: 'text',
});

const spec = buildVisualSpec({
  selection: { x: 40, y: 40, width: 640, height: 360 },
  viewport: { width: 1440, height: 900 },
  elements: [heading, button, search],
  totalIntersecting: 3,
  context: {
    landmarks: ['main', 'section#pricing'],
    headingAbove: 'Our store',
    pageTitle: 'Example Shop',
  },
});

describe('buildVisualSpec', () => {
  it('opens with the region geometry and viewport', () => {
    expect(spec).toContain(
      'Region: 640 x 360 px at viewport position (40, 40); viewport 1440 x 900 px.',
    );
  });

  it('counts elements, text and interactivity', () => {
    expect(spec).toContain('Contains 3 visible elements');
    expect(spec).toContain('2 with visible text, 2 interactive');
  });

  it('keeps the inventory in reading order with verbatim text', () => {
    const headingAt = spec.indexOf('"Pricing plans"');
    const buttonAt = spec.indexOf('"Add to Cart"');
    expect(headingAt).toBeGreaterThan(-1);
    expect(buttonAt).toBeGreaterThan(headingAt);
    expect(spec).toContain('"Add to Cart" - <button>');
    expect(spec).toContain('placeholder "Search products"');
  });

  it('describes the layout rows', () => {
    // Deliberate expectation change (Step 3): one rough row here
    // holds 2 of 3 elements (67%), which crosses the 60% dominance
    // threshold, so the layout line now names the band instead of
    // the bare row count that misled for one-row regions.
    expect(spec).toContain(
      'Layout: elements arrange predominantly in one horizontal band (1 / 2 elements per rough row).',
    );
  });

  it('names the band for a search-bar-like region split into 3 rough rows', () => {
    // A search bar: a leading badge row, the main band of controls a
    // few px lower (tops spread within the 12 px row tolerance), and
    // one element below. Most elements live in the band.
    const band = [
      el({ tag: 'span', text: 'All', rect: { x: 0, y: 0, width: 40, height: 20 } }),
      ...Array.from({ length: 8 }, (_, i) =>
        el({
          tag: 'div',
          rect: { x: 50 + i * 60, y: 30 + (i % 2) * 8, width: 50, height: 24 },
        }),
      ),
      el({ tag: 'div', rect: { x: 0, y: 90, width: 50, height: 20 } }),
    ];
    const bandSpec = buildVisualSpec({
      selection: { x: 0, y: 0, width: 600, height: 130 },
      viewport: { width: 1440, height: 900 },
      elements: band,
      totalIntersecting: band.length,
      context: { landmarks: [], headingAbove: null, pageTitle: 'Shop' },
    });
    expect(bandSpec).toContain(
      'Layout: elements arrange predominantly in one horizontal band (1 / 8 / 1 elements per rough row).',
    );
  });

  it('keeps the plain rough-rows phrasing when no row dominates', () => {
    const grid = [
      el({ rect: { x: 0, y: 0, width: 50, height: 20 } }),
      el({ rect: { x: 60, y: 0, width: 50, height: 20 } }),
      el({ rect: { x: 0, y: 60, width: 50, height: 20 } }),
      el({ rect: { x: 60, y: 60, width: 50, height: 20 } }),
    ];
    const gridSpec = buildVisualSpec({
      selection: { x: 0, y: 0, width: 200, height: 100 },
      viewport: { width: 1440, height: 900 },
      elements: grid,
      totalIntersecting: grid.length,
      context: { landmarks: [], headingAbove: null, pageTitle: 'Grid' },
    });
    expect(gridSpec).toContain(
      'Layout: elements arrange in 2 rough rows (2 / 2 elements per row).',
    );
  });

  it('summarises typography actually used', () => {
    expect(spec).toContain('Typography:');
    expect(spec).toContain('Inter on 2 elements (sizes 16, 24 px; weights 600, 700)');
  });

  it('reports colours as hex with usage counts', () => {
    expect(spec).toContain('Colours:');
    expect(spec).toContain('#ffffff (1)');
    expect(spec).toContain('#0071e3');
  });

  it('reports spacing, radii and shadow facts', () => {
    expect(spec).toContain('padding values 10, 16 px');
    expect(spec).toContain('border radii 8px');
    expect(spec).toContain('no box shadows');
  });

  it('lists interactive elements and context', () => {
    expect(spec).toContain('Interactive elements: 1 x button, 1 x input[type=search]');
    expect(spec).toContain('page "Example Shop"');
    expect(spec).toContain('region sits inside main > section#pricing');
    expect(spec).toContain('nearest heading above: "Our store"');
  });

  it('handles an empty region honestly', () => {
    const empty = buildVisualSpec({
      selection: { x: 0, y: 0, width: 100, height: 100 },
      viewport: { width: 800, height: 600 },
      elements: [],
      totalIntersecting: 0,
      context: { landmarks: [], headingAbove: null, pageTitle: 'T' },
    });
    expect(empty).toContain('Contains 0 visible elements');
    expect(empty).toContain('Interactive elements: none visible in this region.');
  });
});

describe('colorToHex', () => {
  it('converts rgb to hex', () => {
    expect(colorToHex('rgb(0, 113, 227)')).toBe('#0071e3');
  });

  it('notes partial opacity', () => {
    expect(colorToHex('rgba(0, 0, 0, 0.5)')).toBe('#000000 at 50% opacity');
  });

  it('passes through values it cannot parse', () => {
    expect(colorToHex('currentcolor')).toBe('currentcolor');
  });
});

describe('buildVisualSpec media section (v0.6.1)', () => {
  it('surfaces image facts for elements the inventory would skip', () => {
    const thumb = el({
      tag: 'img',
      id: 'img',
      rect: { x: 0, y: 0, width: 360, height: 202 },
      sprite: {
        kind: 'img',
        image: 'https://i.ytimg.com/vi/abc123/hqdefault.jpg',
        position: 'img element',
        size: '480 x 360 px',
      },
    });
    const spec = buildVisualSpec({
      selection: { x: 0, y: 0, width: 400, height: 300 },
      viewport: { width: 1280, height: 720 },
      elements: [thumb],
      totalIntersecting: 1,
      context: { landmarks: [], headingAbove: null, pageTitle: 'T' },
    });
    expect(spec).toContain('Images and sprites (1):');
    expect(spec).toContain('https://i.ytimg.com/vi/abc123/hqdefault.jpg');
  });
});

describe('link target scrubbing (v0.6.6)', () => {
  it('prints origin + path only for an ad click URL', async () => {
    const { buildVisualSpec } = await import('../src/capture/visual-spec');
    const spec = buildVisualSpec({
      selection: { x: 0, y: 0, width: 800, height: 600 },
      viewport: { width: 800, height: 600 },
      totalIntersecting: 1,
      context: { landmarks: [], headingAbove: null, pageTitle: 't' },
      elements: [
        el({
          tag: 'a',
          text: 'Ad',
          interactive: true,
          cursor: 'pointer',
          href: 'https://www.googleadservices.com/pagead/aclk?sa=L&gclid=SECRETCLICKID&x=1',
        }),
      ],
    });
    expect(spec).toContain('links to https://www.googleadservices.com/pagead/aclk');
    expect(spec).not.toContain('gclid');
    expect(spec).not.toContain('SECRETCLICKID');
  });
});

describe('scrubImageUrl inline sources (v0.7.0)', () => {
  it('names data URIs instead of printing a null origin', async () => {
    const { scrubImageUrl } = await import('../src/capture/visual-spec');
    const out = scrubImageUrl("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E");
    expect(out).toMatch(/^inline data URI \(image\/svg\+xml, \d+ chars\)$/);
    expect(out).not.toContain('null');
  });
});
