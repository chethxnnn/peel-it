import { redactSecrets } from '../capture/redact';
import type { DeepInteractions } from '../shared/evidence';

/**
 * Summariser for the interaction half of a Deep Watch (pure).
 *
 * The watch controller (isolated world) records raw observations
 * while the user interacts: clicks and inputs tagged in/out of the
 * peeled component, mutation counts, and visible text changes inside
 * the component. This module turns that raw log into the stored
 * summary: text changes are redacted, deduplicated and capped;
 * component HTML snapshots are redacted and truncated.
 */

export interface RawInteractionLog {
  clicksInComponent: number;
  clicksElsewhere: number;
  inputsInComponent: number;
  mutationCount: number;
  textChanges: string[];
  componentHtmlBefore: string | null;
  componentHtmlAfter: string | null;
  /** performance.now() of each click/input INSIDE the component (v0.7.0). */
  interactionTimesMs?: number[];
}

const TEXT_CHANGE_CAP = 12;
const TEXT_CHANGE_CHARS = 160;
const HTML_CAP = 3000;

export function shapeHtml(raw: string | null): string | null {
  if (raw === null || raw === '') return null;
  const redacted = redactSecrets(raw);
  return redacted.length > HTML_CAP ? `${redacted.slice(0, HTML_CAP)}...` : redacted;
}

export function summarizeInteractions(raw: RawInteractionLog): DeepInteractions {
  const seen = new Set<string>();
  const textChanges: string[] = [];
  for (const change of raw.textChanges) {
    const shaped = redactSecrets(change.replace(/\s+/g, ' ').trim()).slice(0, TEXT_CHANGE_CHARS);
    if (shaped === '' || seen.has(shaped)) continue;
    seen.add(shaped);
    textChanges.push(shaped);
    if (textChanges.length >= TEXT_CHANGE_CAP) break;
  }
  return {
    clicksInComponent: raw.clicksInComponent,
    clicksElsewhere: raw.clicksElsewhere,
    inputsInComponent: raw.inputsInComponent,
    textChanges,
    mutationCount: raw.mutationCount,
    componentHtmlBefore: shapeHtml(raw.componentHtmlBefore),
    componentHtmlAfter: shapeHtml(raw.componentHtmlAfter),
  };
}
