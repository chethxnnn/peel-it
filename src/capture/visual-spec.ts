import type { Rect } from '../content/geometry';
import { scrubTokenLike } from './redact';

/**
 * The Visual Spec builder (Magic MD section 2.2).
 *
 * Turns measured elements from the dragged region into a complete
 * words-and-numbers description of what the region looks like: layout
 * and px geometry, an element inventory in reading order with verbatim
 * visible text, typography, colours, spacing/radii/shadows, visible
 * interactions, and the surrounding context. This text is the
 * guaranteed visual channel of the Magic MD: it survives plain-text
 * copy-paste where a screenshot cannot travel.
 *
 * Pure function over plain data (MeasuredElement), so it is unit
 * tested without a DOM. Deterministic: same input, same text.
 */

/** One element inside the selection, measured in the page (CSS px). */
export interface MeasuredElement {
  tag: string;
  id: string | null;
  classes: string[];
  /** The element's own direct visible text, trimmed (may be ''). */
  text: string;
  rect: Rect;
  /** Ancestor count up to <body> (relative depth inside the page). */
  depth: number;
  fontFamily: string;
  fontSizePx: number;
  fontWeight: number;
  /** Computed colour strings, exactly as the browser reported them. */
  color: string;
  backgroundColor: string;
  display: string;
  borderRadius: string;
  boxShadow: string;
  /** [top, right, bottom, left] in px. */
  paddingPx: [number, number, number, number];
  interactive: boolean;
  cursor: string;
  href: string | null;
  inputType: string | null;
  placeholder: string | null;
  disabled: boolean;
  /** Sprite / image facts (v0.6.0), when the element paints an image. */
  sprite: SpriteFact | null;
  /** v0.9.0 (gap 9): a gradient background-image, verbatim. */
  gradient?: string | null;
}

/**
 * Where an element's image comes from, precisely enough to rebuild:
 * for a CSS sprite, the sheet plus background-position and size are
 * the crop coordinates of this element's icon inside the sheet; for
 * an <img>, the source plus its natural size. Found live 15 Nov 2026:
 * a reader AI graded a capture 90-95% replicable and named the
 * sprite-painted pin icon as a gap precisely because the capture
 * treated it as an anonymous box.
 */
export interface SpriteFact {
  /** 'background' for a CSS sprite, 'img' for an <img> element. */
  kind: 'background' | 'img';
  /** Scrubbed image URL (query values withheld). */
  image: string;
  /** background-position for sprites; 'img element' for <img>. */
  position: string;
  /** background-size for sprites; natural size for <img>. */
  size: string;
}

/** Strip a URL's query values, keep origin + path, scrub tokens. */
export function scrubImageUrl(raw: string): string {
  // v0.7.0: data: URIs have an opaque "null" origin, which printed as
  // "nullimage/svg+xml,..." in the Visual Spec. Name the inline image
  // instead of dumping (or mangling) its payload.
  if (raw.startsWith('data:')) {
    const mime = /^data:([^;,]+)/.exec(raw)?.[1] ?? 'unknown type';
    return `inline data URI (${mime}, ${raw.length} chars)`;
  }
  if (raw.startsWith('blob:')) return 'blob: URL (created by page script)';
  try {
    const parsed = new URL(raw);
    return scrubTokenLike(`${parsed.origin}${parsed.pathname}`);
  } catch {
    return scrubTokenLike(raw.split(/[?#]/)[0] ?? raw);
  }
}

/**
 * Extract sprite facts from computed background values. Returns null
 * unless the background actually paints an image (gradients and
 * 'none' are not sprites).
 */
export function extractSprite(input: {
  backgroundImage: string;
  backgroundPosition: string;
  backgroundSize: string;
}): SpriteFact | null {
  const match = /url\(["']?([^"')]+)["']?\)/.exec(input.backgroundImage);
  if (match === null || match[1] === undefined) return null;
  return {
    kind: 'background',
    image: scrubImageUrl(match[1]),
    position: input.backgroundPosition,
    size: input.backgroundSize,
  };
}

/** Where the region sits on the page, for the context lines. */
export interface SurroundingContext {
  /** Landmark ancestor descriptors, outermost first. */
  landmarks: string[];
  headingAbove: string | null;
  pageTitle: string;
}

export interface VisualSpecInput {
  selection: Rect;
  viewport: { width: number; height: number };
  /** Measured elements, already sorted in reading order. */
  elements: MeasuredElement[];
  /** How many elements intersected the selection before capping. */
  totalIntersecting: number;
  context: SurroundingContext;
}

const INVENTORY_CAP = 40;
const MEDIA_CAP = 10;
const TRANSPARENT = new Set(['rgba(0, 0, 0, 0)', 'transparent']);

function px(n: number): number {
  return Math.round(n);
}

/** Convert a computed rgb()/rgba() string to #rrggbb (alpha noted). */
export function colorToHex(color: string): string {
  const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(
    color.trim(),
  );
  if (!match) return color;
  const toHex = (v: string) => Number(v).toString(16).padStart(2, '0');
  const hex = `#${toHex(match[1] ?? '0')}${toHex(match[2] ?? '0')}${toHex(match[3] ?? '0')}`;
  const alpha = match[4];
  if (alpha !== undefined && Number(alpha) < 1) {
    return `${hex} at ${Math.round(Number(alpha) * 100)}% opacity`;
  }
  return hex;
}

/** Rewrite every rgb()/rgba() inside a gradient (or any CSS value) as hex. */
export function gradientToHex(value: string): string {
  return value.replace(/rgba?\([^)]*\)/g, (m) => colorToHex(m).replace(/ at (\d+)% opacity/, ' $1%'));
}

function countBy<T>(items: T[], key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const k = key(item);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

function sortedCounts(counts: Map<string, number>): [string, number][] {
  return [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
}

/** Group elements into rough rows by their top edge (12 px tolerance). */
function rowCounts(elements: MeasuredElement[]): number[] {
  const rows: { y: number; count: number }[] = [];
  for (const el of elements) {
    const row = rows.find((r) => Math.abs(r.y - el.rect.y) <= 12);
    if (row) row.count += 1;
    else rows.push({ y: el.rect.y, count: 1 });
  }
  return rows.sort((a, b) => a.y - b.y).map((r) => r.count);
}

/** The one-line phrasing of a sprite/image fact, shared by the
 *  inventory lines and the media section. */
export function spriteText(sprite: SpriteFact): string {
  return sprite.kind === 'background'
    ? `sprite: ${sprite.image} at ${sprite.position}, size ${sprite.size} (crop these coordinates from the sheet, or substitute an icon of this box size)`
    : `image: ${sprite.image} (natural ${sprite.size})`;
}

function describeElement(el: MeasuredElement): string {
  const parts: string[] = [];
  const label = el.id ? `<${el.tag}#${el.id}>` : `<${el.tag}>`;
  if (el.text !== '') parts.push(`"${el.text}"`);
  parts.push(label);
  if (el.inputType !== null) parts.push(`type "${el.inputType}"`);
  if (el.placeholder !== null) parts.push(`placeholder "${el.placeholder}"`);
  if (el.disabled) parts.push('disabled');
  parts.push(`${px(el.rect.width)} x ${px(el.rect.height)} px`);
  if (el.text !== '') {
    parts.push(
      `${px(el.fontSizePx)} px / weight ${el.fontWeight} / ${colorToHex(el.color)}`,
    );
    if (!TRANSPARENT.has(el.backgroundColor)) {
      parts.push(`on ${colorToHex(el.backgroundColor)}`);
    }
  } else if (!TRANSPARENT.has(el.backgroundColor) && el.backgroundColor !== '') {
    parts.push(`fill ${colorToHex(el.backgroundColor)}`);
  }
  if (el.gradient != null) parts.push(`gradient ${gradientToHex(el.gradient)}`);
  // Link targets obey the same URL discipline as everything else
  // in the file: origin + path, query values withheld. A live
  // YouTube capture (15 Nov 2026) printed a full Google Ads click
  // URL here, gclid and all - a click identifier tied to the
  // user's ad session - because this one line skipped the scrub.
  if (el.href !== null) parts.push(`links to ${scrubImageUrl(el.href)}`);
  if (el.sprite !== null) parts.push(spriteText(el.sprite));
  return `- ${parts.join(' - ')}`;
}

export function buildVisualSpec(input: VisualSpecInput): string {
  const { selection, viewport, elements, context } = input;
  const lines: string[] = [];

  lines.push(
    `Region: ${px(selection.width)} x ${px(selection.height)} px at viewport position (${px(selection.x)}, ${px(selection.y)}); viewport ${px(viewport.width)} x ${px(viewport.height)} px.`,
  );

  const withText = elements.filter((el) => el.text !== '');
  const interactive = elements.filter((el) => el.interactive);
  const truncationNote =
    input.totalIntersecting > elements.length
      ? ` (showing the first ${elements.length} of ${input.totalIntersecting})`
      : '';
  lines.push(
    `Contains ${elements.length} visible element${elements.length === 1 ? '' : 's'}${truncationNote}: ${withText.length} with visible text, ${interactive.length} interactive.`,
  );

  const rows = rowCounts(elements);
  if (elements.length > 0) {
    if (rows.length === 1) {
      lines.push('Layout: all elements share one horizontal row.');
    } else if (Math.max(...rows) / elements.length >= 0.6) {
      // One rough row holds 60% or more of the elements: visually the
      // region is a single band (a search bar whose parts sit a few px
      // apart groups into several rough rows, and calling it "3 rough
      // rows" misleads the reader about the layout). Name the band,
      // keep the row counts visible for honesty.
      lines.push(
        `Layout: elements arrange predominantly in one horizontal band (${rows.join(' / ')} elements per rough row).`,
      );
    } else if (rows.every((c) => c === 1)) {
      lines.push(`Layout: elements stack vertically in ${rows.length} rows, one element per row.`);
    } else {
      lines.push(
        `Layout: elements arrange in ${rows.length} rough rows (${rows.join(' / ')} elements per row).`,
      );
    }
  }

  // Inventory: text-bearing and interactive elements, in reading order.
  const inventory = elements.filter((el) => el.text !== '' || el.interactive);
  if (inventory.length > 0) {
    lines.push('Reading order:');
    for (const el of inventory.slice(0, INVENTORY_CAP)) {
      lines.push(describeElement(el));
    }
    if (inventory.length > INVENTORY_CAP) {
      lines.push(
        `- ... and ${inventory.length - INVENTORY_CAP} more elements in reading order.`,
      );
    }
  }

  // Media: image/sprite-bearing elements get their own lines. The
  // inventory above only lists text-bearing and interactive
  // elements, which silently dropped every thumbnail in a media
  // feed (found live 15 Nov 2026: a YouTube home capture with 498
  // intersecting elements surfaced zero image facts).
  const media = elements.filter((el) => el.sprite !== null);
  if (media.length > 0) {
    lines.push(`Images and sprites (${media.length}):`);
    for (const el of media.slice(0, MEDIA_CAP)) {
      const label = el.id ? `<${el.tag}#${el.id}>` : `<${el.tag}>`;
      lines.push(`- ${label} - ${px(el.rect.width)} x ${px(el.rect.height)} px - ${spriteText(el.sprite as SpriteFact)}`);
    }
    if (media.length > MEDIA_CAP) {
      lines.push(`- ... and ${media.length - MEDIA_CAP} more image elements.`);
    }
  }

  // Typography: families with the sizes and weights actually used.
  const textElements = withText;
  if (textElements.length > 0) {
    const byFamily = countBy(textElements, (el) => el.fontFamily);
    const familyParts = sortedCounts(byFamily).map(([family, count]) => {
      const inFamily = textElements.filter((el) => el.fontFamily === family);
      const sizes = [...new Set(inFamily.map((el) => px(el.fontSizePx)))].sort(
        (a, b) => a - b,
      );
      const weights = [...new Set(inFamily.map((el) => el.fontWeight))].sort(
        (a, b) => a - b,
      );
      return `${family} on ${count} element${count === 1 ? '' : 's'} (sizes ${sizes.join(', ')} px; weights ${weights.join(', ')})`;
    });
    lines.push(`Typography: ${familyParts.join('; ')}.`);
  }

  // Colours: foreground and non-transparent background, most used first.
  const colorCounts = countBy(elements, (el) => colorToHex(el.color));
  const bgCounts = countBy(
    elements.filter((el) => !TRANSPARENT.has(el.backgroundColor)),
    (el) => colorToHex(el.backgroundColor),
  );
  const colorParts: string[] = [];
  if (colorCounts.size > 0) {
    colorParts.push(
      `text ${sortedCounts(colorCounts).map(([c, n]) => `${c} (${n})`).join(', ')}`,
    );
  }
  if (bgCounts.size > 0) {
    colorParts.push(
      `backgrounds ${sortedCounts(bgCounts).map(([c, n]) => `${c} (${n})`).join(', ')}`,
    );
  }
  if (colorParts.length > 0) {
    lines.push(`Colours: ${colorParts.join('; ')}.`);
  }

  // Spacing and shape.
  const shapeParts: string[] = [];
  const paddings = new Set<number>();
  for (const el of elements) {
    for (const v of el.paddingPx) if (v > 0) paddings.add(px(v));
  }
  if (paddings.size > 0) {
    shapeParts.push(
      `padding values ${[...paddings].sort((a, b) => a - b).join(', ')} px`,
    );
  }
  const radii = [...new Set(elements.map((el) => el.borderRadius))].filter(
    (r) => r !== '0px' && r !== '',
  );
  if (radii.length > 0) shapeParts.push(`border radii ${radii.join(', ')}`);
  const shadows = [...new Set(elements.map((el) => el.boxShadow))].filter(
    (s) => s !== 'none' && s !== '',
  );
  shapeParts.push(
    shadows.length > 0 ? `shadows: ${shadows.join('; ')}` : 'no box shadows',
  );
  lines.push(`Spacing and shape: ${shapeParts.join('; ')}.`);

  // Visible interactions.
  if (interactive.length > 0) {
    const kinds = countBy(interactive, (el) =>
      el.inputType !== null ? `${el.tag}[type=${el.inputType}]` : el.tag,
    );
    lines.push(
      `Interactive elements: ${sortedCounts(kinds).map(([k, n]) => `${n} x ${k}`).join(', ')}; cursor styles seen: ${[...new Set(interactive.map((el) => el.cursor))].join(', ')}.`,
    );
  } else {
    lines.push('Interactive elements: none visible in this region.');
  }

  // Surrounding context.
  const contextParts: string[] = [`page "${context.pageTitle}"`];
  if (context.landmarks.length > 0) {
    contextParts.push(`region sits inside ${context.landmarks.join(' > ')}`);
  }
  if (context.headingAbove !== null) {
    contextParts.push(`nearest heading above: "${context.headingAbove}"`);
  }
  lines.push(`Context: ${contextParts.join('; ')}.`);

  return lines.join('\n');
}
