import { composedChildren, composedContains, composedParent, deepElements, deepRect } from './deep-dom';
import { scrubTokenLike } from './redact';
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

/**
 * v0.7.0 PRIVACY FIX: digest attributes were copied verbatim, so an
 * href like "/cart?session=<token>" reached the MD with its query
 * intact - the one URL path in the file that skipped the scrub every
 * other section applies. URL-bearing attributes keep path only
 * (query and hash withheld); every value is token-scrubbed.
 */
export function scrubAttr(name: string, value: string): string {
  if (name === 'href' || name === 'action' || name === 'src') {
    const cut = value.split(/[?#]/)[0] ?? value;
    const withheld = cut.length < value.length ? '?[query withheld]' : '';
    return `${scrubTokenLike(cut)}${withheld}`;
  }
  return scrubTokenLike(value);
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
      attrs[name] = scrubAttr(name, value).slice(0, MAX_ATTR_CHARS);
      if (Object.keys(attrs).length >= MAX_ATTRS) return attrs;
    }
  }
  let dataCount = 0;
  for (const name of el.getAttributeNames()) {
    if (!name.startsWith('data-') || dataCount >= 3) continue;
    const value = el.getAttribute(name);
    if (value !== null && value !== '') {
      attrs[name] = scrubAttr(name, value).slice(0, MAX_ATTR_CHARS);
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
  const shadowNote =
    (el as HTMLElement).shadowRoot != null
      ? 'shadow-root'
      : el.tagName === 'IFRAME'
        ? frameNote(el)
        : null;
  if (depth < MAX_DEPTH) {
    // v0.9.0 (gap 4): open shadow roots and same-origin frames are
    // part of the component; their children are walked like any other.
    const visibleChildren = composedChildren(el).filter(
      (child) => !SKIP_TAGS.has(child.tagName.toUpperCase()),
    );
    truncatedChildren = Math.max(
      0,
      visibleChildren.length - MAX_CHILDREN,
    );
    for (const child of visibleChildren.slice(0, MAX_CHILDREN)) {
      children.push(serialize(child, depth + 1));
    }
  } else {
    truncatedChildren = composedChildren(el).filter(
      (child) => !SKIP_TAGS.has(child.tagName.toUpperCase()),
    ).length;
  }
  const text = ownText(el);
  const attrs = semanticAttrs(el);
  if (shadowNote !== null) attrs['peel:contains'] = shadowNote;
  return {
    tag: el.tagName.toLowerCase(),
    id: el.id !== '' ? el.id : null,
    classes: [...el.classList].slice(0, 4),
    attrs,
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
function frameNote(el: Element): string {
  try {
    return (el as HTMLIFrameElement).contentDocument?.body
      ? 'same-origin iframe document'
      : 'cross-origin iframe (not readable)';
  } catch {
    return 'cross-origin iframe (not readable)';
  }
}

function lowestCommonAncestor(elements: Element[]): Element | null {
  const first = elements[0];
  if (first === undefined) return null;
  let candidate: Element | null = composedParent(first);
  while (candidate !== null) {
    const c = candidate;
    if (elements.every((el) => composedContains(c, el))) return c;
    candidate = composedParent(candidate);
  }
  return null;
}

function pickRoot(selection: Rect): Element | Element[] | null {
  const contained: { el: Element; area: number }[] = [];
  const all = [...deepElements(document.body)];
  for (const item of all) {
    const el = item.el;
    if (el.id === 'peel-it-overlay-host' || el.id === 'peel-it-net-host' || SKIP_TAGS.has(el.tagName.toUpperCase())) continue;
    const rect = deepRect(item);
    if (rect.width === 0 || rect.height === 0) continue;
    if (fullyInside(rect, selection)) {
      contained.push({ el, area: rect.width * rect.height });
    }
  }
  const containedSet = new Set(contained.map((c) => c.el));
  const topmost = contained.filter((c) => {
    // Topmost = no contained composed ancestor (a component inside a
    // shadow root whose host is also inside the region is not topmost).
    let p = composedParent(c.el);
    while (p !== null) {
      if (containedSet.has(p)) return false;
      p = composedParent(p);
    }
    return true;
  });
  if (topmost.length === 1) return topmost[0]?.el ?? null;
  if (topmost.length > 1) {
    // v0.7.0: a region usually holds SEVERAL sibling blocks (a header
    // row plus cards). The old rule kept only the largest one, so the
    // digest described one card out of five. Prefer the lowest common
    // ancestor when it is still about the region's size; otherwise
    // return every topmost block, in document order, as one region.
    const lca = lowestCommonAncestor(topmost.map((c) => c.el));
    if (lca !== null && lca !== document.body && lca !== document.documentElement) {
      const r = lca.getBoundingClientRect();
      if (r.width * r.height <= selection.width * selection.height * 1.5) return lca;
    }
    return topmost
      .map((c) => c.el)
      .sort((a, b) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
      );
  }

  const centerX = selection.x + selection.width / 2;
  const centerY = selection.y + selection.height / 2;
  let best: Element | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  for (const item of all) {
    const el = item.el;
    if (el.id === 'peel-it-overlay-host' || el.id === 'peel-it-net-host' || SKIP_TAGS.has(el.tagName.toUpperCase())) continue;
    const rect = deepRect(item);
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
  while (root !== null && composedParent(root) !== null && root !== document.body) {
    const parent = composedParent(root) as Element;
    const parentRect = parent.getBoundingClientRect();
    if (parentRect.width * parentRect.height > selection.width * selection.height * 1.5) {
      break;
    }
    root = parent;
  }
  return root;
}

export function buildDomDigest(selection: Rect, rootOverride?: Element): DomDigest {
  const picked = rootOverride ?? pickRoot(selection);
  if (picked === null) {
    return { root: null, rendered: renderDomDigest(null), elementCount: 0, relatedCount: 0 };
  }
  if (Array.isArray(picked)) {
    // Several sibling blocks: a synthetic region node holds them, so
    // nothing the user dragged over is dropped from the digest.
    const blocks = picked.slice(0, MAX_CHILDREN);
    const root: DomDigestNode = {
      tag: 'region',
      id: null,
      classes: [],
      attrs: {},
      dormant: false,
      text: '',
      children: blocks.map((el) => serialize(el, 1)),
      truncatedChildren: Math.max(0, picked.length - MAX_CHILDREN),
    };
    const elementCount = blocks.reduce((n, el) => n + [...deepElements(el)].length + 1, 0);
    return {
      root,
      rendered: `(region spanning ${picked.length} separate blocks)\n${renderDomDigest(root)}`,
      elementCount,
      relatedCount: 0,
    };
  }
  const rootEl = picked;
  const elementCount = [...deepElements(rootEl)].length + 1;
  const root = serialize(rootEl, 0);
  const related = collectRelatedNodes(rootEl);
  let rendered = renderDomDigest(root);
  if (related.length > 0) {
    const blocks = related.map((node) => {
      const lines = renderDomDigest(node).split('\n');
      const capped =
        lines.length > RELATED_MAX_LINES
          ? [...lines.slice(0, RELATED_MAX_LINES), `... ${lines.length - RELATED_MAX_LINES} more lines`]
          : lines;
      return capped.join('\n');
    });
    rendered +=
      '\n\nRelated nodes elsewhere in the document (referenced by this component, or named like it; usually hidden templates and mount points the page keeps outside the component itself):\n' +
      blocks.join('\n');
  }
  return { root, rendered, elementCount, relatedCount: related.length };
}

const RELATED_MAX_NODES = 6;
const RELATED_MAX_LINES = 14;

/** Facts the related-node predicate judges; kept DOM-free for tests. */
export interface RelatedFacts {
  id: string;
  classes: string[];
  /** display:none, visibility:hidden, or the hidden attribute. */
  hidden: boolean;
  /** No element children and no own text. */
  empty: boolean;
  isTemplate: boolean;
  /** Reached through an id reference from inside the component. */
  referenced: boolean;
}

/**
 * Precision-first, like every matcher in this codebase: a node counts
 * as related when the component references its id directly, or when
 * its id/classes carry a distinctive component token AND the page
 * conceals it (hidden, or a template). Emptiness alone does NOT
 * qualify: modern pages are full of empty JS service elements
 * (YouTube's manager singletons), and v0.6.1's live re-peel showed
 * them flooding this section on name fragments alone. A visible,
 * populated node that merely shares a name fragment is page
 * content, not a relative.
 */
export function relatedMatch(facts: RelatedFacts, tokens: string[]): boolean {
  if (facts.referenced) return true;
  const marker = `${facts.id} ${facts.classes.join(' ')}`.toLowerCase();
  const named = tokens.some((token) => token !== '' && marker.includes(token));
  if (!named) return false;
  return facts.hidden || facts.isTemplate;
}

/**
 * Layout vocabulary, not identity: fragments every component system
 * reuses (YouTube's style-scope classes being the live example) must
 * never act as matching tokens, or half the document becomes a
 * "relative" (found live 15 Nov 2026).
 */
const RELATED_STOPWORDS = new Set([
  'style', 'scope', 'style-scope', 'content', 'contents', 'container',
  'wrapper', 'element', 'component', 'renderer', 'manager', 'items',
  'inner', 'outer', 'main', 'body', 'header', 'footer',
]);

interface AncestorLike {
  tagName: string;
  parentElement: AncestorLike | null;
}

/**
 * Distinctive name fragments of the component root, for matching.
 * Identity comes from the root's OWN name only (v0.6.3): harvesting
 * descendant ids let generic inside-names (button, title, meta)
 * vote, and concealed masthead chrome collided with them in the
 * second live re-peel. Descendants are the component's contents,
 * not its name.
 *
 * v0.6.5 refines "own name" once more, from a live miss: YouTube
 * stamps a style-scoping class naming the PARENT component onto
 * its children, so <yt-searchbox> carries the class "ytd-masthead"
 * (its parent), and every concealed masthead node matched it. Own
 * name therefore means: the id, the tag name when it is a custom
 * element, and classes EXCLUDING any class that equals an
 * ancestor's tag name (a scoping stamp, not an identity).
 */
export function relatedTokens(rootEl: {
  id: string;
  tagName?: string;
  classList: Iterable<string>;
  parentElement?: AncestorLike | null;
}): string[] {
  const ancestorTags = new Set<string>();
  let node = rootEl.parentElement ?? null;
  for (let depth = 0; node && depth < 12; depth += 1) {
    ancestorTags.add(node.tagName.toLowerCase());
    node = node.parentElement;
  }
  const tag =
    rootEl.tagName && rootEl.tagName.includes('-')
      ? rootEl.tagName.toLowerCase()
      : '';
  const ownClasses = [...rootEl.classList].filter(
    (cls) => !ancestorTags.has(cls.toLowerCase()),
  );
  const raw = [rootEl.id, tag, ...ownClasses];
  const tokens = new Set<string>();
  for (const value of raw) {
    for (const fragment of value.toLowerCase().split(/[^a-z0-9]+/)) {
      if (fragment.length >= 5 && !RELATED_STOPWORDS.has(fragment)) {
        tokens.add(fragment);
      }
    }
    if (value.length >= 8 && !RELATED_STOPWORDS.has(value.toLowerCase())) {
      tokens.add(value.toLowerCase());
    }
  }
  return [...tokens];
}

/** Ids the component points at: aria wiring, data targets, anchors. */
function referencedIds(rootEl: Element): Set<string> {
  const ids = new Set<string>();
  const carriers = [rootEl, ...rootEl.querySelectorAll('*')];
  for (const el of carriers) {
    for (const attr of ['aria-controls', 'aria-owns', 'data-target']) {
      const value = el.getAttribute(attr);
      if (value) {
        for (const id of value.split(/\s+/)) {
          const clean = id.replace(/^#/, '');
          if (clean !== '') ids.add(clean);
        }
      }
    }
    const href = el.getAttribute('href');
    if (href !== null && href.startsWith('#') && href.length > 1) {
      ids.add(href.slice(1));
    }
  }
  return ids;
}

function collectRelatedNodes(rootEl: Element): DomDigestNode[] {
  const tokens = relatedTokens(rootEl);
  const referenced = referencedIds(rootEl);
  const found: DomDigestNode[] = [];
  const seenSignatures = new Set<string>();
  for (const el of document.querySelectorAll('body *')) {
    if (found.length >= RELATED_MAX_NODES) break;
    // One entry per node signature: a grid of sibling cards carries
    // the same concealed helper in every card, and listing it six
    // times (live capture, 15 Nov 2026) taught the reader nothing
    // beyond the first.
    const signature = `${el.tagName}|${el.id}|${[...el.classList].join(' ')}`;
    if (seenSignatures.has(signature)) continue;
    seenSignatures.add(signature);
    // TEMPLATE is skipped for the digest itself but is a prime
    // related-node candidate: parked markup is what templates are.
    if (el.id === 'peel-it-overlay-host') continue;
    if (el.tagName !== 'TEMPLATE' && SKIP_TAGS.has(el.tagName)) continue;
    if (el === rootEl || rootEl.contains(el)) continue;
    const style = window.getComputedStyle(el as HTMLElement);
    const facts: RelatedFacts = {
      id: el.id,
      classes: [...el.classList],
      hidden:
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        el.hasAttribute('hidden'),
      empty: el.children.length === 0 && ownText(el) === '',
      isTemplate: el.tagName === 'TEMPLATE',
      referenced: el.id !== '' && referenced.has(el.id),
    };
    if (relatedMatch(facts, tokens)) {
      found.push(serialize(el, 0));
    }
  }
  return found;
}
