import type { Rect } from '../content/geometry';
import type { DomDigest, DomDigestNode } from '../shared/evidence';

/**
 * Pipeline step C2 (digest half): a pruned DOM subtree for the region
 * (Magic MD section 2.3). Semantic tags, ids and classes are kept;
 * text is trimmed; depth and breadth are capped so the digest stays
 * readable inside the MD. The renderer is a pure function over the
 * node tree and unit-test friendly; the builder walks the live DOM.
 */

const MAX_DEPTH = 8;
const MAX_CHILDREN = 12;
const MAX_NODE_TEXT_CHARS = 80;
const SKIP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE', 'BR',
]);

function collapseText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function ownText(el: Element): string {
  let text = '';
  for (const node of el.childNodes) {
    if (node.nodeType === 3) text += node.textContent ?? '';
  }
  return collapseText(text).slice(0, MAX_NODE_TEXT_CHARS);
}

const SEMANTIC_ATTRS = [
  'action', 'method', 'name', 'type', 'href', 'placeholder',
  'aria-label', 'role', 'for', 'alt', 'title',
];
const MAX_ATTRS = 9;
const MAX_ATTR_CHARS = 120;
const DORMANT_PATTERN = /(attach|suggest|dropdown|popover|results|listbox|autocomplete|overlay|modal)/i;

/**
 * Curated semantic attributes for one element. `value` is excluded on
 * purpose: it holds user text, not structure. data-* hooks are capped
 * at three - they are framework wiring, and nine attributes per node
 * is the readability ceiling for the digest.
 */
function semanticAttrs(el: Element): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const name of SEMANTIC_ATTRS) {
    const value = el.getAttribute(name);
    if (value !== null && value !== '') {
      attrs[name] = value.slice(0, MAX_ATTR_CHARS);
      if (Object.keys(attrs).length >= MAX_ATTRS) return attrs;
    }
  }
  let dataCount = 0;
  for (const name of el.getAttributeNames()) {
    if (!name.startsWith('data-') || dataCount >= 3) continue;
    const value = el.getAttribute(name);
    if (value !== null && value !== '') {
      attrs[name] = value.slice(0, MAX_ATTR_CHARS);
      dataCount += 1;
      if (Object.keys(attrs).length >= MAX_ATTRS) break;
    }
  }
  return attrs;
}

/**
 * A dormant container: no children, no text, but an id or class that
 * names it as a mount point. Page code fills these at interaction
 * time (suggestion lists, popovers), so the digest flags them instead
 * of letting them read as meaningless empty divs.
 */
function isDormant(el: Element, text: string): boolean {
  if (el.children.length > 0 || text !== '') return false;
  const marker = `${el.id} ${[...el.classList].join(' ')}`;
  return DORMANT_PATTERN.test(marker);
}

function serialize(el: Element, depth: number): DomDigestNode {
  const children: DomDigestNode[] = [];
  let truncatedChildren = 0;
  if (depth < MAX_DEPTH) {
    const visibleChildren = [...el.children].filter(
      (child) => !SKIP_TAGS.has(child.tagName),
    );
    truncatedChildren = Math.max(
      0,
      visibleChildren.length - MAX_CHILDREN,
    );
    for (const child of visibleChildren.slice(0, MAX_CHILDREN)) {
      children.push(serialize(child, depth + 1));
    }
  } else {
    truncatedChildren = [...el.children].filter(
      (child) => !SKIP_TAGS.has(child.tagName),
    ).length;
  }
  const text = ownText(el);
  return {
    tag: el.tagName.toLowerCase(),
    id: el.id !== '' ? el.id : null,
    classes: [...el.classList].slice(0, 4),
    attrs: semanticAttrs(el),
    dormant: isDormant(el, text),
    text,
    children,
    truncatedChildren,
  };
}

/** Render the digest tree as indented plain text (pure). */
export function renderDomDigest(node: DomDigestNode | null): string {
  if (node === null) {
    return '(no DOM root could be isolated for this region)';
  }
  const lines: string[] = [];
  const walk = (n: DomDigestNode, depth: number): void => {
    const indent = '  '.repeat(depth);
    const idPart = n.id !== null ? `#${n.id}` : '';
    const classPart =
      n.classes.length > 0 ? `.${n.classes.join('.')}` : '';
    const textPart = n.text !== '' ? ` "${n.text}"` : '';
    lines.push(`${indent}<${n.tag}${idPart}${classPart}>${textPart}`);
    const attrEntries = Object.entries(n.attrs);
    if (attrEntries.length > 0) {
      const rendered = attrEntries.map(([k, v]) => `${k}="${v}"`).join(' ');
      lines.push(`${indent}  [attrs: ${rendered}]`);
    }
    if (n.dormant) {
      lines.push(
        `${indent}  [dormant container: empty at capture; page code likely mounts content here at interaction time]`,
      );
    }
    for (const child of n.children) walk(child, depth + 1);
    if (n.truncatedChildren > 0) {
      lines.push(
        `${'  '.repeat(depth + 1)}... ${n.truncatedChildren} more element${n.truncatedChildren === 1 ? '' : 's'}`,
      );
    }
  };
  walk(node, 0);
  return lines.join('\n');
}

function fullyInside(rect: DOMRect, s: Rect, tolerance = 1): boolean {
  return (
    rect.left >= s.x - tolerance &&
    rect.top >= s.y - tolerance &&
    rect.right <= s.x + s.width + tolerance &&
    rect.bottom <= s.y + s.height + tolerance
  );
}

/**
 * Choose the digest root: the largest topmost element fully inside the
 * selection. Failing that, climb from the smallest element under the
 * selection's centre while the parent still belongs to the region.
 */
function pickRoot(selection: Rect): Element | null {
  const contained: { el: Element; area: number }[] = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.id === 'peel-it-overlay-host' || SKIP_TAGS.has(el.tagName)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (fullyInside(rect, selection)) {
      contained.push({ el, area: rect.width * rect.height });
    }
  }
  const topmost = contained.filter(
    (c) =>
      c.el.parentElement === null ||
      !contained.some((other) => other.el === c.el.parentElement),
  );
  if (topmost.length > 0) {
    topmost.sort((a, b) => b.area - a.area);
    return topmost[0]?.el ?? null;
  }

  const centerX = selection.x + selection.width / 2;
  const centerY = selection.y + selection.height / 2;
  let best: Element | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  for (const el of document.querySelectorAll('body *')) {
    if (el.id === 'peel-it-overlay-host' || SKIP_TAGS.has(el.tagName)) continue;
    const rect = el.getBoundingClientRect();
    if (
      centerX >= rect.left &&
      centerX <= rect.right &&
      centerY >= rect.top &&
      centerY <= rect.bottom &&
      rect.width * rect.height < bestArea
    ) {
      best = el;
      bestArea = rect.width * rect.height;
    }
  }
  let root = best;
  while (root !== null && root.parentElement !== null && root !== document.body) {
    const parent = root.parentElement;
    const parentRect = parent.getBoundingClientRect();
    if (parentRect.width * parentRect.height > selection.width * selection.height * 1.5) {
      break;
    }
    root = parent;
  }
  return root;
}

export function buildDomDigest(selection: Rect): DomDigest {
  const rootEl = pickRoot(selection);
  if (rootEl === null) {
    return { root: null, rendered: renderDomDigest(null), elementCount: 0 };
  }
  const elementCount = rootEl.querySelectorAll('*').length + 1;
  const root = serialize(rootEl, 0);
  return { root, rendered: renderDomDigest(root), elementCount };
}
