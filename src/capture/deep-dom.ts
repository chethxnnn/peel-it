/**
 * Composed-tree helpers (v0.9.0, gap 4): web-component sites (YouTube,
 * Reddit, Salesforce) render most of their UI inside open shadow roots,
 * and many widgets live in same-origin iframes. document.querySelectorAll
 * sees none of it, so captures of those sites came back nearly empty.
 *
 * deepElements walks the light DOM, every OPEN shadow root and every
 * same-origin iframe, in document order (a host's shadow subtree right
 * after the host). Each element carries the offset of its frame, so a
 * getBoundingClientRect inside an iframe can be moved into the top
 * page's viewport coordinates. Closed shadow roots and cross-origin
 * frames cannot be read by any extension script; callers report that.
 */

export interface DeepElement {
  el: Element;
  /** Viewport offset of the frame that holds el (0 for the top page). */
  dx: number;
  dy: number;
  /** True when el sits inside a shadow root (any depth). */
  inShadow: boolean;
  /** True when el sits inside a same-origin iframe. */
  inFrame: boolean;
}

export interface DeepWalkStats {
  shadowRoots: number;
  frames: number;
  /** Cross-origin frames that could not be entered. */
  blockedFrames: number;
}

const MAX_NODES = 60000;

/** Only an Element root (not a Document/ShadowRoot) can own a shadow. */
function depthGuard(root: ParentNode): boolean {
  return (root as Node).nodeType === 1;
}

export function* deepElements(
  root: ParentNode,
  stats: DeepWalkStats = { shadowRoots: 0, frames: 0, blockedFrames: 0 },
  dx = 0,
  dy = 0,
  inShadow = false,
  inFrame = false,
  budget = { left: MAX_NODES },
): Generator<DeepElement> {
  const ownShadow = (root as HTMLElement).shadowRoot;
  if (ownShadow && depthGuard(root)) {
    stats.shadowRoots += 1;
    yield* deepElements(ownShadow, stats, dx, dy, true, inFrame, budget);
  }
  for (const el of root.querySelectorAll('*')) {
    if (budget.left-- <= 0) return;
    yield { el, dx, dy, inShadow, inFrame };
    const shadow = (el as HTMLElement).shadowRoot;
    if (shadow) {
      stats.shadowRoots += 1;
      yield* deepElements(shadow, stats, dx, dy, true, inFrame, budget);
    }
    if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
      let doc: Document | null = null;
      try {
        doc = (el as HTMLIFrameElement).contentDocument;
      } catch {
        doc = null;
      }
      if (doc?.body) {
        stats.frames += 1;
        const r = el.getBoundingClientRect();
        const frameEl = el as HTMLElement;
        yield* deepElements(
          doc.body,
          stats,
          dx + r.left + frameEl.clientLeft,
          dy + r.top + frameEl.clientTop,
          inShadow,
          true,
          budget,
        );
      } else {
        stats.blockedFrames += 1;
      }
    }
  }
}

/** Parent across shadow boundaries (the host) and frames (the iframe). */
export function composedParent(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const parent = el.parentNode;
  if (parent && (parent as ShadowRoot).host) return (parent as ShadowRoot).host;
  if (parent && parent.nodeType === 9) {
    try {
      return ((parent as Document).defaultView?.frameElement as Element | null) ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

/** contains() that sees through shadow roots and same-origin frames. */
export function composedContains(ancestor: Element, el: Element): boolean {
  let node: Element | null = el;
  let guard = 0;
  while (node !== null && guard++ < 512) {
    if (node === ancestor) return true;
    node = composedParent(node);
  }
  return false;
}

/** getComputedStyle from the element's own window (iframes have their own). */
export function styleOf(el: Element, pseudo?: string): CSSStyleDeclaration {
  const view = el.ownerDocument.defaultView ?? window;
  return view.getComputedStyle(el, pseudo);
}

/** Bounding rect moved into the top page's viewport coordinates. */
export function deepRect(item: DeepElement): DOMRect {
  const r = item.el.getBoundingClientRect();
  if (item.dx === 0 && item.dy === 0) return r;
  return new DOMRect(r.x + item.dx, r.y + item.dy, r.width, r.height);
}

/** Children in the composed tree: shadow children first, then light. */
export function composedChildren(el: Element): Element[] {
  const out: Element[] = [];
  const shadow = (el as HTMLElement).shadowRoot;
  if (shadow) out.push(...shadow.children);
  if (el.tagName === 'IFRAME') {
    try {
      const body = (el as HTMLIFrameElement).contentDocument?.body;
      if (body) out.push(...body.children);
    } catch {
      // cross-origin: not readable
    }
  }
  if (!shadow) out.push(...el.children);
  else {
    // Light children of a host only render through <slot>s; they are
    // still part of the component's structure, so keep them after.
    out.push(...el.children);
  }
  return out;
}
