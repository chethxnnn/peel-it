import { markOverlayClosed } from '../shared/own-ui';
import tokensCss from '../design/tokens.css?inline';
import { runCapture } from '../capture/capture';
import {
  clampRectHorizontally,
  formatSizeLabel,
  normalizeRect,
  type Point,
  type Rect,
} from './geometry';
import {
  climbChild,
  climbParent,
  elementDescriptor,
  hoverStack,
  stackTop,
} from './pick';
import overlayCss from './overlay.css?inline';

/**
 * The Peel It drag-selection overlay.
 *
 * Mounts a single host element on the page and renders everything inside
 * a closed Shadow DOM root, so host-page CSS cannot leak in or out and
 * removing the host removes every trace of the overlay.
 *
 * States: idle (dim + hint) -> dragging (spotlight rect + size chip)
 * -> selected (rect stays, frosted note card appears). Esc or a click
 * on the dim dismisses. The card exists ONLY before Go: pressing
 * "Peel it" dismisses the overlay immediately, with the same feel as
 * Esc, and the capture engine (src/capture/capture.ts) continues
 * headlessly in this content script - it never needed the overlay,
 * only the frozen selection and note. All progress and the result
 * live in the side panel; there is no status line on the page.
 */

type OverlayState = 'picking' | 'dragging' | 'selected';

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
  private readonly targetLabel: HTMLSpanElement;

  private state: OverlayState = 'picking';
  private dragOrigin: Point | null = null;
  private dragCurrent: Point | null = null;
  private selection: Rect | null = null;
  private lastChipLabel = '';
  // Element-pick state (v0.6.0): the climb stack's base is the
  // hovered element, its top is the current pick; ArrowUp/ArrowDown
  // walk the lineage. A plain click locks the pick; a press that
  // moves past the drag threshold becomes a region drag instead, so
  // one gesture surface serves both modes.
  private pickStack: Element[] = [];
  private hoverPoint: Point | null = null;
  private downPoint: Point | null = null;
  private pickedElement: Element | null = null;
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

    this.stage = el('div', 'peel-stage is-picking');
    this.dim = el('div', 'peel-dim');
    this.rectEl = el('div', 'peel-rect');
    this.rectEl.hidden = true;
    this.chip = el('div', 'peel-chip');
    this.chip.hidden = true;
    this.hint = el('div', 'peel-hint');
    this.hint.innerHTML =
      '<span><b>Click</b> to pick</span><i></i><span><b>Drag</b> for a region</span><i></i><span><kbd>↑</kbd><kbd>↓</kbd> climb</span><i></i><span><kbd>esc</kbd> cancel</span>';

    // The note card (v0.8 redesign): a compact command surface. Header
    // names what was selected; quick prompts fill the note with phrasing
    // the intent classifier already understands; one primary action.
    this.card = el('div', 'peel-card');
    this.card.hidden = true;
    const header = el('div', 'peel-card-head');
    header.innerHTML =
      '<svg viewBox="0 0 32 32" width="18" height="18" aria-hidden="true"><rect x="2" y="2" width="28" height="28" rx="8" fill="currentColor"/><rect x="8.5" y="8.5" width="15" height="15" rx="3" fill="none" stroke="var(--peel-on-primary)" stroke-width="2.4"/><path d="M23.5 8.5V15L17 8.5Z" fill="var(--peel-brand)"/></svg><span class="peel-card-title">Peel It</span>';
    this.targetLabel = el('span', 'peel-card-target');
    header.append(this.targetLabel);
    this.input = document.createElement('input');
    this.input.className = 'peel-card-input';
    this.input.type = 'text';
    this.input.placeholder = 'Ask anything about it…';
    this.input.setAttribute('aria-label', 'Your question (optional)');
    const prompts = el('div', 'peel-card-prompts');
    for (const text of ['How does it work?', 'Rebuild this', 'Styling and layout', 'Where is the data from?']) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'peel-prompt';
      chip.textContent = text;
      chip.addEventListener('click', () => {
        this.input.value = text;
        this.input.focus();
      });
      chip.addEventListener('keydown', (event) => event.stopPropagation());
      prompts.append(chip);
    }
    this.goButton = document.createElement('button');
    this.goButton.className = 'peel-card-go';
    this.goButton.type = 'button';
    this.goButton.innerHTML = 'Peel it <kbd>⏎</kbd>';
    this.goButton.addEventListener('click', this.handleGo);
    // Same seal for keys pressed while the button holds focus.
    this.goButton.addEventListener('keydown', (event) => event.stopPropagation());
    this.goButton.addEventListener('keyup', (event) => event.stopPropagation());
    this.input.addEventListener('keydown', (event) => {
      // The note box is a sealed typing surface. Events from inside
      // a shadow DOM are composed, so without this stop every
      // keystroke leaks to the page, and shortcut-driven sites act
      // on them: YouTube opens its shortcuts overlay on '?' and
      // steals focus to its search box on '/', GitHub and X
      // navigate on single letters. Found live 15 Nov 2026.
      event.stopPropagation();
      if (event.key === 'Enter') this.handleGo();
    });
    this.input.addEventListener('keyup', (event) => event.stopPropagation());
    this.input.addEventListener('keypress', (event) => event.stopPropagation());
    this.statusEl = el('p', 'peel-card-note');
    this.statusEl.textContent = 'Leave blank for a full analysis.';
    const footer = el('div', 'peel-card-foot');
    footer.append(this.statusEl, this.goButton);
    this.card.append(header, this.input, prompts, footer);

    this.stage.append(this.dim, this.rectEl, this.chip, this.hint, this.card);
    shadow.appendChild(this.stage);

    this.stage.addEventListener('pointerdown', this.handlePointerDown);
    this.stage.addEventListener('pointermove', this.handlePointerMove);
    this.stage.addEventListener('pointerup', this.handlePointerUp);
    // v0.9.0 (gap 5): the page scrolls while picking or dragging, so
    // tall components can be selected; once a selection is locked the
    // page holds still underneath the card.
    this.stage.addEventListener('wheel', this.handleWheel, { passive: false });
    window.addEventListener('scroll', this.handleScroll, true);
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
    window.removeEventListener('scroll', this.handleScroll, true);
    this.host.remove();
    markOverlayClosed();
    this.onDismiss?.();
  }

  // -- events ---------------------------------------------------------

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      // Removal is synchronous - dismissal lands well inside the 120ms
      // exit budget, with no animation gating it.
      event.preventDefault();
      event.stopPropagation();
      this.destroy();
      return;
    }
    if (this.state !== 'picking') return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      const next =
        event.key === 'ArrowUp'
          ? climbParent(this.pickStack)
          : climbChild(this.pickStack);
      const top = stackTop(next);
      // Never climb onto <body> or <html>: picking the whole page is
      // the region drag's job, not the picker's.
      if (top !== null && top !== document.body && top !== document.documentElement) {
        this.pickStack = next;
      }
      this.scheduleRender();
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      this.lockPick();
    }
  };

  private handleWheel = (event: WheelEvent): void => {
    if (this.state === 'selected') event.preventDefault();
  };

  private handleScroll = (): void => {
    if (this.state === 'picking' || this.state === 'dragging') this.scheduleRender();
  };

  /** Drag origin in viewport coordinates at the current scroll. */
  private originInViewport(): Point | null {
    if (!this.dragOrigin) return null;
    return { x: this.dragOrigin.x - window.scrollX, y: this.dragOrigin.y - window.scrollY };
  }

  private handleResize = (): void => {
    // A selection made against a different viewport is meaningless.
    if (this.state === 'dragging' || this.state === 'selected') {
      this.destroy();
    }
  };

  private handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    if (this.state === 'selected') {
      // Clicking the card keeps it; clicking anywhere else dismisses.
      if (event.target instanceof Node && this.card.contains(event.target)) {
        return;
      }
      this.destroy();
      return;
    }
    if (this.state !== 'picking') return;
    this.downPoint = { x: event.clientX, y: event.clientY };
    this.updateHover(this.downPoint);
    this.stage.setPointerCapture(event.pointerId);
  };

  private handlePointerMove = (event: PointerEvent): void => {
    if (this.state === 'dragging') {
      this.dragCurrent = { x: event.clientX, y: event.clientY };
      this.scheduleRender();
      return;
    }
    if (this.state !== 'picking') return;
    const point = { x: event.clientX, y: event.clientY };
    if (this.downPoint !== null) {
      // A press that travels past the threshold is a region drag,
      // not a pick: hand the gesture to the drag flow untouched.
      const travelled = Math.max(
        Math.abs(point.x - this.downPoint.x),
        Math.abs(point.y - this.downPoint.y),
      );
      if (travelled > MIN_SELECTION_PX) {
        this.state = 'dragging';
        this.stage.classList.remove('is-picking');
        // Page coordinates, so the page can scroll mid-drag.
        this.dragOrigin = { x: this.downPoint.x + window.scrollX, y: this.downPoint.y + window.scrollY };
        this.dragCurrent = point;
        this.downPoint = null;
        this.pickStack = [];
        this.pickedElement = null;
        this.dim.hidden = true;
        this.hint.hidden = true;
        this.rectEl.hidden = false;
        this.chip.hidden = false;
        this.lastChipLabel = '';
        this.scheduleRender();
      }
      return;
    }
    this.hoverPoint = point;
    this.scheduleRender();
  };

  private handlePointerUp = (event: PointerEvent): void => {
    if (this.state === 'picking') {
      // A press released without travelling is a pick click.
      this.downPoint = null;
      this.lockPick();
      return;
    }
    if (this.state !== 'dragging' || !this.dragOrigin) return;
    const origin = this.originInViewport() ?? this.dragOrigin;
    const rect = clampRectHorizontally(
      normalizeRect(origin, {
        x: event.clientX,
        y: event.clientY,
      }),
      window.innerWidth,
    );
    this.dragOrigin = null;
    this.dragCurrent = null;
    if (rect.width < MIN_SELECTION_PX || rect.height < MIN_SELECTION_PX) {
      // A click, not a selection - return to picking cleanly.
      this.state = 'picking';
      this.stage.classList.add('is-picking');
      this.rectEl.hidden = true;
      this.chip.hidden = true;
      this.dim.hidden = false;
      this.hint.hidden = false;
      return;
    }
    this.selection = rect;
    this.state = 'selected';
    this.stage.classList.add('is-selected');
    this.render(); // settle the rect precisely at its final geometry
    this.showCard(rect);
  };

  /**
   * Resolve the element under a point, ignoring the overlay itself
   * (elementsFromPoint reports the host for anything inside the
   * shadow stage). Landing on <body>/<html> means no pick: the page
   * itself is region territory.
   */
  private updateHover(point: Point): void {
    const candidates = document.elementsFromPoint(point.x, point.y);
    const target = candidates.find(
      (candidate) =>
        candidate !== this.host &&
        candidate.id !== 'peel-it-overlay-host' &&
        candidate !== document.body &&
        candidate !== document.documentElement,
    );
    if (target === undefined) {
      if (this.pickStack.length > 0) this.pickStack = [];
      return;
    }
    if (this.pickStack[0] !== target) {
      this.pickStack = hoverStack(target);
    }
  }

  /** Lock the current pick: freeze element + rect, open the card. */
  private lockPick(): void {
    const target = stackTop(this.pickStack);
    if (target === null || this.state !== 'picking') return;
    const domRect = target.getBoundingClientRect();
    if (domRect.width === 0 || domRect.height === 0) return;
    // A picked element keeps its full height (gap 5): taller than the
    // viewport is captured in full with a stitched screenshot.
    const rect = clampRectHorizontally(
      {
        x: domRect.x,
        y: domRect.y,
        width: domRect.width,
        height: domRect.height,
      },
      window.innerWidth,
    );
    this.pickedElement = target;
    this.selection = rect;
    this.state = 'selected';
    this.stage.classList.remove('is-picking');
    this.stage.classList.add('is-selected');
    this.dim.hidden = true;
    this.hint.hidden = true;
    this.rectEl.hidden = false;
    this.chip.hidden = false;
    this.render();
    this.showCard(rect);
  }

  // -- capture ------------------------------------------------------

  /**
   * Go: freeze the selection and the verbatim note, dismiss the
   * overlay IMMEDIATELY (the exact same removal as Esc), then run
   * the capture engine headlessly. The content script module lives
   * on in the page after the overlay is gone, so in-page collection
   * proceeds untouched and hands to the service worker as usual for
   * bundles, MD generation and downloads. Progress and the result
   * live only in the side panel: the stub the pipeline writes at Go
   * time raises the panel's writing line, and the finished job (or
   * the failure) lands in its history.
   */
  private handleGo = (): void => {
    if (this.state !== 'selected' || this.selection === null) return;
    const rect = { ...this.selection };
    const note = this.input.value;
    const picked = this.pickedElement;
    this.destroy();
    void runCapture(
      {
        rect,
        note,
        kind: picked !== null ? 'element' : 'region',
        rootElement: picked,
      },
      {
        hideForScreenshot: async () => {
          // Nothing to hide: the overlay is already gone. Still yield
          // two frames so the removal has actually painted before the
          // worker photographs the tab, or the dim would land in the
          // crop.
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => resolve());
            });
          });
        },
        restoreAfterScreenshot: () => {
          // Nothing to restore - the overlay does not come back.
        },
      },
    ).catch(() => {
      // runCapture records its own failures in the job record (the
      // stub is marked failed, or goes Interrupted if the capture
      // never finished). There is no card left to report on, and
      // that is the point: the panel is the only surface.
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
    if (this.state === 'picking') {
      this.renderPick();
      return;
    }
    const rect =
      this.state === 'dragging' && this.dragOrigin && this.dragCurrent
        ? clampRectHorizontally(
            normalizeRect(this.originInViewport() ?? this.dragOrigin, this.dragCurrent),
            window.innerWidth,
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

  /** Pick-mode highlight: frame the current pick, chip names it. */
  private renderPick(): void {
    if (this.hoverPoint !== null && this.downPoint === null) {
      this.updateHover(this.hoverPoint);
    }
    const target = stackTop(this.pickStack);
    if (target === null) {
      this.rectEl.hidden = true;
      this.chip.hidden = true;
      return;
    }
    const domRect = target.getBoundingClientRect();
    if (domRect.width === 0 || domRect.height === 0) {
      this.rectEl.hidden = true;
      this.chip.hidden = true;
      return;
    }
    const rect: Rect = {
      x: domRect.x,
      y: domRect.y,
      width: domRect.width,
      height: domRect.height,
    };
    // The rect's own 9999px shadow takes over the dimming from here.
    this.dim.hidden = true;
    this.rectEl.hidden = false;
    this.chip.hidden = false;
    this.rectEl.style.transform = `translate(${rect.x}px, ${rect.y}px)`;
    this.rectEl.style.width = `${rect.width}px`;
    this.rectEl.style.height = `${rect.height}px`;
    const label = `${elementDescriptor({
      tag: target.tagName,
      id: target.id,
      classes: [...target.classList],
      text: ownTextOf(target),
    })} · ${formatSizeLabel(rect)}`;
    if (label !== this.lastChipLabel) {
      this.chip.textContent = label;
      this.lastChipLabel = label;
    }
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
    const picked = this.pickedElement;
    this.targetLabel.textContent =
      picked !== null
        ? `${elementDescriptor({ tag: picked.tagName, id: picked.id, classes: [...picked.classList], text: ownTextOf(picked) })} · ${formatSizeLabel(rect)}`
        : `Region · ${formatSizeLabel(rect)}`;
    this.chip.hidden = true;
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

/** An element's own direct text (no descendants), whitespace-folded. */
function ownTextOf(el: Element): string {
  let text = '';
  for (const node of el.childNodes) {
    if (node.nodeType === 3) text += node.textContent ?? '';
  }
  return text.replace(/\s+/g, ' ').trim();
}
