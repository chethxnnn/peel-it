/**
 * Element-pick helpers (v0.6.0): the pure half of pick mode.
 *
 * The overlay owns the DOM work (elementsFromPoint, highlight
 * rendering); everything decidable without a live page lives here so
 * it can be unit tested: how an element is described on the chip, and
 * how the parent/child climb moves through the hovered lineage.
 */

export interface ElementParts {
  tag: string;
  id: string;
  classes: string[];
  /** The element's own direct text, trimmed (may be ''). */
  text: string;
}

const MAX_DESCRIPTOR_TEXT = 28;

/**
 * The chip descriptor for a picked element: tag plus the strongest
 * identifier available (id, else first class, else its own text).
 * Examples: "div#glow-ingress-block", "span.nav-line-1",
 * "button \"Search\"".
 */
export function elementDescriptor(parts: ElementParts): string {
  const tag = parts.tag.toLowerCase();
  if (parts.id !== '') return `${tag}#${parts.id}`;
  const firstClass = parts.classes.find((c) => c !== '');
  if (firstClass !== undefined) return `${tag}.${firstClass}`;
  const text = parts.text.replace(/\s+/g, ' ').trim();
  if (text !== '') {
    const clipped =
      text.length > MAX_DESCRIPTOR_TEXT
        ? `${text.slice(0, MAX_DESCRIPTOR_TEXT)}...`
        : text;
    return `${tag} "${clipped}"`;
  }
  return tag;
}

/** Structural minimum the climb needs from a DOM element. */
export interface PickNode {
  parentElement: PickNode | null;
  firstElementChild: PickNode | null;
}

/** A fresh climb stack for a newly hovered element. */
export function hoverStack<T>(target: T): T[] {
  return [target];
}

/**
 * ArrowUp: climb to the parent. The stack grows; the top is always
 * the current pick. Stops at an element with no parent (the overlay
 * additionally refuses to climb above <body>).
 */
export function climbParent<T extends PickNode>(stack: readonly T[]): T[] {
  const top = stack[stack.length - 1];
  if (top === undefined || top.parentElement === null) return [...stack];
  return [...stack, top.parentElement as T];
}

/**
 * ArrowDown: undo the last climb if there is one; otherwise descend
 * into the current pick's first element child. This makes Up/Down a
 * reversible walk along one lineage plus a first step into children,
 * which is the traversal a person actually wants when the hover
 * landed one level too deep or too shallow.
 */
export function climbChild<T extends PickNode>(stack: readonly T[]): T[] {
  if (stack.length > 1) return stack.slice(0, -1);
  const top = stack[stack.length - 1];
  if (top === undefined || top.firstElementChild === null) return [...stack];
  return [...stack, top.firstElementChild as T];
}

/** The current pick: the top of the stack, or null when empty. */
export function stackTop<T>(stack: readonly T[]): T | null {
  return stack[stack.length - 1] ?? null;
}
