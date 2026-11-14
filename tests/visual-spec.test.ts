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
    expect(spec).toContain('Layout: elements arrange in 2 rough rows (1 / 2 elements per row).');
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
