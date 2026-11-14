import tokensCss from '../design/tokens.css?inline';
import { runCapture } from '../capture/capture';
import {
  clampRectToViewport,
  formatSizeLabel,
  normalizeRect,
  type Point,
  type Rect,
} from './geometry';
import overlayCss from './overlay.css?inline';

/**
 * The Peel It drag-selection overlay.
 *
 * Mounts a single host element on the page and renders everything inside
 * a closed Shadow DOM root, so host-page CSS cannot leak in or out and
 * removing the host removes every trace of the overlay.
 *
 * States: idle (dim + hint) -> dragging (spotlight rect + size chip)
 * -> selected (rect stays, frosted note card appears) -> capturing
 * (the pipeline runs; the card shows the single status line) ->
 * captured (the line reports the result). Esc or a click on the dim
 * dismisses from any state except capturing, where dismissal waits
 * for the pipeline so its status is never lost mid-flight.
 *
 * Step 2: the card's Go button runs the capture engine
 * (src/capture/capture.ts) and the card's one status line is the
 * approved single-line UI: "Writing your MD file..." while working,
 * a result sentence when done. No phase rows, ever.
 */

type OverlayState = 'idle' | 'dragging' | 'selected' | 'capturing' | 'captured';

/** Drags smaller than this (CSS px) count as clicks, not selections. */
const MIN_SELECTION_PX = 6;
/** Space kept between the note card and the viewport edges. */
const CARD_MARGIN_PX = 12;
/** Gap between the selection rect and the card / size chip. */
const FLOAT_GAP_PX = 10;

export class PeelOverlay {
  private readonly host: HTMLDivElement;
  private readonly stage: HTMLDivElement;
  private readonly dim: HTMLDivElement;
  private readonly hint: HTMLDivElement;
  private readonly rectEl: HTMLDivElement;
  private readonly chip: HTMLDivElement;
  private readonly card: HTMLDivElement;
  private readonly input: HTMLInputElement;
  private readonly goButton: HTMLButtonElement;
  private readonly statusEl: HTMLParagraphElement;

  private state: OverlayState = 'idle';
  private dragOrigin: Point | null = null;
  private dragCurrent: Point | null = null;
  private selection: Rect | null = null;
  private lastChipLabel = '';
  private rafId = 0;
  private destroyed = false;

  /** Called once, after the overlay has fully removed itself. */
  onDismiss: (() => void) | null = null;

  constructor() {
    this.host = document.createElement('div');
    this.host.id = 'peel-it-overlay-host';
    // The host MUST win the page's stacking war: fixed at the maximum
    // z-index, appended last to <html>. Without this, sticky site
    // headers (Amazon's navbar, z-index ~100) paint above the overlay
    // and swallow drags over the top band of the page - the exact bug
    // found in the Step 1 smoke test (14 Nov 2026). pointer-events:
    // none on the host lets the shadow stage opt back in with auto,
    // so the host box itself never blocks anything extra.
    this.host.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
    const shadow = this.host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `${tokensCss}\n${overlayCss}`;
    shadow.appendChild(style);

    this.stage = el('div', 'peel-stage');
    this.dim = el('div', 'peel-dim');
    this.rectEl = el('div', 'peel-rect');
    this.rectEl.hidden = true;
    this.chip = el('div', 'peel-chip');
    this.chip.hidden = true;
    this.hint = el('div', 'peel-hint');
    this.hint.innerHTML =
      'Drag to select a region &nbsp;·&nbsp; <kbd>Esc</kbd> to cancel';

    this.card = el('div', 'peel-card');
    this.card.hidden = true;
    const label = el('label', 'peel-card-label');
    label.textContent = 'Ask something - or nothing at all';
    const row = el('div', 'peel-card-row');
    this.input = document.createElement('input');
    this.input.className = 'peel-card-input';
    this.input.type = 'text';
    this.input.placeholder = 'How does this work?';
    this.goButton = document.createElement('button');
    this.goButton.className = 'peel-card-go';
    this.goButton.type = 'button';
    this.goButton.textContent = 'Peel it';
    this.goButton.addEventListener('click', this.handleGo);
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') this.handleGo();
    });
    this.statusEl = el('p', 'peel-card-note');
    this.statusEl.textContent =
      'The note is optional - with no note, Peel It runs the full analysis.';
    row.append(this.input, this.goButton);
    this.card.append(label, row, this.statusEl);

    this.stage.append(this.dim, this.rectEl, this.chip, this.hint, this.card);
    shadow.appendChild(this.stage);

    this.stage.addEventListener('pointerdown', this.handlePointerDown);
    this.stage.addEventListener('pointermove', this.handlePointerMove);
    this.stage.addEventListener('pointerup', this.handlePointerUp);
    // The page must not scroll or react underneath the overlay.
    this.stage.addEventListener('wheel', prevent, { passive: false });
    this.stage.addEventListener('contextmenu', prevent);
    window.addEventListener('keydown', this.handleKeyDown, true);
    window.addEventListener('resize', this.handleResize);
  }

  mount(): void {
    document.documentElement.appendChild(this.host);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('keydown', this.handleKeyDown, true);
    window.removeEventListener('resize', this.handleResize);
    this.host.remove();
    this.onDismiss?.();
  }

  // -- events ---------------------------------------------------------

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      // While capturing, Esc waits: the pipeline owns the card until
      // it reports, so its result line is never lost mid-flight.
      if (this.state === 'capturing') return;
      // Removal is synchronous - dismissal lands well inside the 120ms
      // exit budget, with no animation gating it.
      event.preventDefault();
      event.stopPropagation();
      this.destroy();
    }
  };

  private handleResize = (): void => {
    // A selection made against a different viewport is meaningless.
    if (this.state === 'dragging' || this.state === 'selected') {
      this.destroy();
    }
  };

  private handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    if (this.state === 'capturing') return;
    if (this.state === 'selected' || this.state === 'captured') {
      // Clicking the card keeps it; clicking anywhere else dismisses.
      if (event.target instanceof Node && this.card.contains(event.target)) {
        return;
      }
      this.destroy();
      return;
    }
    if (this.state !== 'idle') return;
    this.state = 'dragging';
    this.dragOrigin = { x: event.clientX, y: event.clientY };
    this.dragCurrent = this.dragOrigin;
    this.stage.setPointerCapture(event.pointerId);
    this.dim.hidden = true;
    this.hint.hidden = true;
    this.rectEl.hidden = false;
    this.chip.hidden = false;
    this.scheduleRender();
  };

  private handlePointerMove = (event: PointerEvent): void => {
    if (this.state !== 'dragging') return;
    this.dragCurrent = { x: event.clientX, y: event.clientY };
    this.scheduleRender();
  };

  private handlePointerUp = (event: PointerEvent): void => {
    if (this.state !== 'dragging' || !this.dragOrigin) return;
    const rect = clampRectToViewport(
      normalizeRect(this.dragOrigin, {
        x: event.clientX,
        y: event.clientY,
      }),
      window.innerWidth,
      window.innerHeight,
    );
    this.dragOrigin = null;
    this.dragCurrent = null;
    if (rect.width < MIN_SELECTION_PX || rect.height < MIN_SELECTION_PX) {
      // A click, not a selection - return to idle cleanly.
      this.state = 'idle';
      this.rectEl.hidden = true;
      this.chip.hidden = true;
      this.dim.hidden = false;
      this.hint.hidden = false;
      return;
    }
    this.selection = rect;
    this.state = 'selected';
    this.render(); // settle the rect precisely at its final geometry
    this.showCard(rect);
  };

  // -- capture ------------------------------------------------------

  /**
   * Go: hand the frozen selection and the verbatim note to the capture
   * engine. The card shows the single status line throughout - the
   * internal pipeline stages are never surfaced as rows.
   */
  private handleGo = (): void => {
    if (this.state !== 'selected' || this.selection === null) return;
    const rect = { ...this.selection };
    const note = this.input.value;
    this.state = 'capturing';
    this.input.disabled = true;
    this.goButton.disabled = true;
    this.statusEl.textContent = 'Writing your MD file...';
    void runCapture(
      { rect, note, kind: 'region' },
      {
        hideForScreenshot: async () => {
          this.stage.style.visibility = 'hidden';
          // Wait for the hidden state to actually paint before the
          // worker photographs the tab, or the dim lands in the crop.
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => resolve());
            });
          });
        },
        restoreAfterScreenshot: () => {
          this.stage.style.visibility = 'visible';
        },
      },
    )
      .then((outcome) => {
        if (this.destroyed) return;
        this.state = 'captured';
        this.statusEl.textContent = outcome.statusLine;
      })
      .catch(() => {
        if (this.destroyed) return;
        this.state = 'captured';
        this.statusEl.textContent =
          'Capture failed - nothing was saved. Esc to close.';
      });
  };

  // -- rendering --------------------------------------------------------

  /** Coalesce pointermove storms into one style write per frame. */
  private scheduleRender(): void {
    if (this.rafId) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.render();
    });
  }

  private render(): void {
    const rect =
      this.state === 'dragging' && this.dragOrigin && this.dragCurrent
        ? clampRectToViewport(
            normalizeRect(this.dragOrigin, this.dragCurrent),
            window.innerWidth,
            window.innerHeight,
          )
        : this.selection;
    if (!rect) return;

    this.rectEl.style.transform = `translate(${rect.x}px, ${rect.y}px)`;
    this.rectEl.style.width = `${rect.width}px`;
    this.rectEl.style.height = `${rect.height}px`;

    const label = formatSizeLabel(rect);
    if (label !== this.lastChipLabel) {
      this.chip.textContent = label;
      this.lastChipLabel = label;
    }
    // Chip sits above the rect's top-left corner, flipping below when
    // the rect hugs the top of the viewport.
    const chipY =
      rect.y > 36 ? rect.y - FLOAT_GAP_PX - 22 : rect.y + FLOAT_GAP_PX;
    this.chip.style.transform = `translate(${rect.x}px, ${chipY}px)`;
  }

  /**
   * Place the note card so it is ALWAYS fully inside the viewport.
   *
   * The card is measured after unhiding (never estimated - an earlier
   * version guessed a fixed height and the card could overflow off
   * the bottom or top edge; smoke test, 14 Nov 2026). Placement
   * preference: below the selection, then above it, then docked
   * inside the selection's bottom or top (for tall / full-screen
   * selections), and finally clamped hard into the viewport margins -
   * overlapping the selection is acceptable, leaving the screen is not.
   */
  private showCard(rect: Rect): void {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = FLOAT_GAP_PX;
    const m = CARD_MARGIN_PX;

    this.card.hidden = false;
    this.card.style.visibility = 'hidden';
    const w = this.card.offsetWidth;
    const h = this.card.offsetHeight;

    const below = rect.y + rect.height + gap;
    const above = rect.y - gap - h;
    const insideBottom = rect.y + rect.height - gap - h;
    const insideTop = rect.y + gap;

    let y: number;
    if (below + h <= vh - m) y = below;
    else if (above >= m) y = above;
    else if (insideBottom >= m) y = insideBottom;
    else if (insideTop + h <= vh - m) y = insideTop;
    else y = m;
    y = Math.min(Math.max(y, m), Math.max(m, vh - h - m));

    const x = Math.min(
      Math.max(rect.x, m),
      Math.max(m, vw - w - m),
    );

    this.card.style.left = `${x}px`;
    this.card.style.top = `${y}px`;
    this.card.style.visibility = 'visible';
    this.input.focus();
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function prevent(event: Event): void {
  event.preventDefault();
}
