/**
 * Pure geometry helpers for the drag-selection overlay.
 *
 * Everything here works in CSS pixels relative to the viewport (the same
 * coordinate space as PointerEvent.clientX/clientY and fixed-position
 * elements), so no devicePixelRatio conversion is needed anywhere in the
 * overlay. These functions are deliberately DOM-free so they can be unit
 * tested in isolation.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Build a rect from two drag corners, whichever direction the user
 * dragged. The result always has non-negative width/height with (x, y)
 * at the top-left corner.
 */
export function normalizeRect(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

/**
 * Clamp a rect so it lies fully inside a viewport of the given size.
 * A rect larger than the viewport is shrunk to fit; a rect pushed past
 * an edge is pulled back (and shrunk if its origin went negative).
 */
export function clampRectToViewport(
  rect: Rect,
  viewportWidth: number,
  viewportHeight: number,
): Rect {
  const width = Math.min(Math.max(rect.width, 0), Math.max(viewportWidth, 0));
  const height = Math.min(
    Math.max(rect.height, 0),
    Math.max(viewportHeight, 0),
  );
  const x = Math.min(Math.max(rect.x, 0), Math.max(viewportWidth - width, 0));
  const y = Math.min(
    Math.max(rect.y, 0),
    Math.max(viewportHeight - height, 0),
  );
  return { x, y, width, height };
}

/** Live label for the size chip that follows the drag, e.g. "640 × 360 px". */
export function formatSizeLabel(rect: Rect): string {
  const w = Math.round(rect.width);
  const h = Math.round(rect.height);
  return `${w} × ${h} px`;
}

/** Tallest selection Peel It captures (stitched screenshot), in CSS px. */
export const MAX_SELECTION_HEIGHT_PX = 12000;

/**
 * v0.9.0 (gap 5): selections may be taller than the viewport (the page
 * scrolls while selecting, and a picked element keeps its full height).
 * Only the horizontal axis is clamped to the viewport; the height is
 * capped at MAX_SELECTION_HEIGHT_PX.
 */
export function clampRectHorizontally(rect: Rect, viewportWidth: number): Rect {
  const width = Math.min(Math.max(rect.width, 0), Math.max(viewportWidth, 0));
  const x = Math.min(Math.max(rect.x, 0), Math.max(viewportWidth - width, 0));
  const height = Math.min(Math.max(rect.height, 0), MAX_SELECTION_HEIGHT_PX);
  return { x, y: rect.y, width, height };
}
