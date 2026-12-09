// Everything Peel It mounts on a page lives under a host whose id starts with
// "peel-it-". Recorders use these helpers so our own UI never shows up in a
// capture (the overlay, the scanner, the watch chip, the design toast).

export const OWN_PREFIX = 'peel-it-';
const OWN_SELECTOR = `[id^="${OWN_PREFIX}"]`;

export function isPeelUi(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.id.startsWith(OWN_PREFIX)) return true;
  return target.closest(OWN_SELECTOR) !== null;
}

let overlayClosedAt = 0;
/** The overlay calls this as it closes; the key or click that closed it is ours too. */
export function markOverlayClosed(now: number = Date.now()): void {
  overlayClosedAt = now;
}

/** True while the peel overlay (pick mode) is on screen, and for a short grace
 *  period after, so the Enter or click that confirmed a peel is not recorded. */
export function overlayOpen(doc: Document = document, now: number = Date.now()): boolean {
  return doc.getElementById('peel-it-overlay-host') !== null || now - overlayClosedAt < 400;
}

/** Text guard for exports: our own ids must never reach a file. */
export function leaksOwnUi(text: string): boolean {
  return /peel-it-(overlay|net|watch|design)[\w-]*/.test(text);
}
