import { prettyRadius } from '../shared/radius';
import type { Rect } from '../content/geometry';
import {
  composedContains,
  composedParent,
  deepElements,
  deepRect,
  styleOf,
  type DeepWalkStats,
} from './deep-dom';
import {
  extractSprite,
  scrubImageUrl,
  type MeasuredElement,
  type SurroundingContext,
} from './visual-spec';

/**
 * Pipeline step C2 (measurement half): walk every element that
 * intersects the selection and record plain measured data - geometry,
 * computed typography and colour, text - for the Visual Spec builder
 * and the style summary. Runs synchronously at Go time, so everything
 * the pipeline needs from the page is extracted before the user can
 * close the tab.
 *
 * DOM references never leave this module: the output is plain data.
 */

const MAX_MEASURED_ELEMENTS = 300;
const MAX_TEXT_CHARS = 120;
const MAX_CLASSES = 6;
const SKIP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'LINK', 'META', 'TITLE', 'HEAD', 'BR', 'HR',
  'NOSCRIPT', 'TEMPLATE', 'SVG', 'PATH',
]);
const INTERACTIVE_TAGS = new Set([
  'A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY', 'VIDEO', 'AUDIO',
]);
const LANDMARK_TAGS = new Set([
  'HEADER', 'NAV', 'MAIN', 'SECTION', 'ARTICLE', 'ASIDE', 'FOOTER', 'FORM',
]);
const LANDMARK_ROLES = new Set([
  'banner', 'navigation', 'main', 'complementary', 'contentinfo', 'search',
  'form',
]);

export interface MeasureResult {
  elements: MeasuredElement[];
  totalIntersecting: number;
  context: SurroundingContext;
  /**
   * The measured DOM nodes, in the same order as `elements`. Live
   * references for the design-detail pass only; never serialised.
   */
  nodes: HTMLElement[];
  /** What the composed-tree walk entered (shadow roots, frames). */
  walk: DeepWalkStats;
}

interface RefEntry {
  el: HTMLElement;
  rect: DOMRect;
}

function collapseText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function ownText(el: HTMLElement): string {
  let text = '';
  for (const node of el.childNodes) {
    if (node.nodeType === 3) text += node.textContent ?? '';
  }
  return collapseText(text).slice(0, MAX_TEXT_CHARS);
}

function depthOf(el: HTMLElement): number {
  let depth = 0;
  let node: Element | null = el;
  while (node !== null && node !== document.body && depth < 64) {
    depth += 1;
    node = composedParent(node);
  }
  return depth;
}

function parsePx(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function parseWeight(value: string): number {
  const n = Number.parseInt(value, 10);
  if (Number.isFinite(n)) return n;
  if (value === 'bold') return 700;
  return 400;
}

function firstFontFamily(value: string): string {
  const first = value.split(',')[0] ?? value;
  return first.trim().replace(/^["']|["']$/g, '');
}

function intersects(a: DOMRect, s: Rect): boolean {
  return (
    a.right > s.x &&
    a.left < s.x + s.width &&
    a.bottom > s.y &&
    a.top < s.y + s.height
  );
}

function gradientOf(backgroundImage: string): string | null {
  return /gradient\(/.test(backgroundImage) ? backgroundImage : null;
}

function toMeasured(el: HTMLElement, rect: DOMRect): MeasuredElement {
  const style = styleOf(el);
  const tag = el.tagName.toLowerCase();
  const role = el.getAttribute('role');
  const anchor = el.closest('a');
  return {
    tag,
    id: el.id !== '' ? el.id : null,
    classes: [...el.classList].slice(0, MAX_CLASSES),
    text: ownText(el),
    rect: {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
    depth: depthOf(el),
    fontFamily: firstFontFamily(style.fontFamily),
    fontSizePx: parsePx(style.fontSize),
    fontWeight: parseWeight(style.fontWeight),
    color: style.color,
    backgroundColor: style.backgroundColor,
    display: style.display,
    borderRadius: prettyRadius(style.borderRadius),
    boxShadow: style.boxShadow,
    paddingPx: [
      parsePx(style.paddingTop),
      parsePx(style.paddingRight),
      parsePx(style.paddingBottom),
      parsePx(style.paddingLeft),
    ],
    interactive:
      INTERACTIVE_TAGS.has(el.tagName) ||
      role === 'button' ||
      role === 'link' ||
      el.isContentEditable,
    cursor: style.cursor,
    gradient: gradientOf(style.backgroundImage),
    href:
      el instanceof HTMLAnchorElement
        ? el.href
        : anchor !== null
          ? anchor.href
          : null,
    inputType:
      el instanceof HTMLInputElement
        ? el.type
        : el instanceof HTMLTextAreaElement
          ? 'textarea'
          : null,
    placeholder:
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
        ? el.placeholder !== ''
          ? el.placeholder
          : null
        : null,
    disabled:
      (el instanceof HTMLButtonElement ||
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement) &&
      el.disabled,
    sprite:
      extractSprite({
        backgroundImage: style.backgroundImage,
        backgroundPosition: style.backgroundPosition,
        backgroundSize: style.backgroundSize,
      }) ??
      (el instanceof HTMLImageElement && (el.currentSrc || el.src) !== ''
        ? {
            kind: 'img' as const,
            image: scrubImageUrl(el.currentSrc || el.src),
            position: 'img element',
            size: `${el.naturalWidth} x ${el.naturalHeight} px`,
          }
        : null),
  };
}

function describeLandmark(el: HTMLElement): string | null {
  const role = el.getAttribute('role');
  if (LANDMARK_TAGS.has(el.tagName) || (role !== null && LANDMARK_ROLES.has(role))) {
    const tag = el.tagName.toLowerCase();
    return el.id !== '' ? `${tag}#${el.id}` : tag;
  }
  return null;
}

function lowestCommonComposedAncestor(els: Element[]): Element | null {
  const first = els[0];
  if (first === undefined) return null;
  let candidate: Element | null = first;
  while (candidate !== null) {
    const c = candidate;
    if (els.every((el) => composedContains(c, el))) return c;
    candidate = composedParent(candidate);
  }
  return null;
}

/**
 * v0.9.0 (gap 10): the landmarks come from the region's own root (the
 * picked element, or the lowest common ancestor of what was measured),
 * not from the element under the selection's centre. A drag over a
 * header and the top of main used to say "inside main" only.
 */
function buildContext(refs: RefEntry[], selection: Rect, scope?: Element | null): SurroundingContext {
  const anchor =
    scope ?? lowestCommonComposedAncestor(refs.slice(0, 120).map((r) => r.el));
  const landmarks: string[] = [];
  let node: Element | null = anchor;
  while (node !== null && node !== document.body && landmarks.length < 4) {
    const descriptor = describeLandmark(node as HTMLElement);
    if (descriptor !== null) landmarks.unshift(descriptor);
    node = composedParent(node);
  }

  let headingAbove: string | null = null;
  let bestBottom = Number.NEGATIVE_INFINITY;
  for (const heading of document.querySelectorAll('h1, h2, h3')) {
    const rect = heading.getBoundingClientRect();
    if (rect.height === 0) continue;
    if (rect.bottom <= selection.y + 4 && rect.bottom > bestBottom) {
      bestBottom = rect.bottom;
      headingAbove = collapseText(heading.textContent ?? '').slice(0, 100);
    }
  }

  return { landmarks, headingAbove, pageTitle: document.title };
}

/**
 * `scope` (v0.7.0): in element-pick mode only the picked element's own
 * subtree is measured. Measuring by rectangle alone pulled in sticky
 * headers, floating badges and neighbours that merely overlapped the
 * picked element's box.
 */
export function measureSelection(selection: Rect, scope?: Element | null): MeasureResult {
  const refs: RefEntry[] = [];
  let totalIntersecting = 0;
  const walk: DeepWalkStats = { shadowRoots: 0, frames: 0, blockedFrames: 0 };
  for (const item of deepElements(document.body, walk)) {
    const el = item.el as HTMLElement;
    if (el.id.startsWith('peel-it-')) continue;
    if (SKIP_TAGS.has(el.tagName.toUpperCase())) continue;
    if (scope != null && !composedContains(scope, el)) continue;
    const rect = deepRect(item);
    if (rect.width === 0 || rect.height === 0) continue;
    if (!intersects(rect, selection)) continue;
    const style = styleOf(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    totalIntersecting += 1;
    if (refs.length < MAX_MEASURED_ELEMENTS) refs.push({ el, rect });
  }

  // Reading order: row by row (16 px bands), left to right inside a row.
  // v0.7.0: bands use the vertical CENTRE with a 24 px band, so a
  // 26 px logo and a 37 px search box on the same header row land in
  // the same band (top-edge bands put the input before the logo).
  refs.sort((a, b) => {
    const rowA = Math.floor((a.rect.y + a.rect.height / 2) / 24);
    const rowB = Math.floor((b.rect.y + b.rect.height / 2) / 24);
    if (rowA !== rowB) return rowA - rowB;
    if (a.rect.x !== b.rect.x) return a.rect.x - b.rect.x;
    return a.rect.y - b.rect.y;
  });

  return {
    elements: refs.map((r) => toMeasured(r.el, r.rect)),
    totalIntersecting,
    context: buildContext(refs, selection, scope),
    nodes: refs.map((r) => r.el),
    walk,
  };
}
