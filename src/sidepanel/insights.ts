import type { Evidence, RecipeResult } from '../shared/evidence';

/**
 * Token insights for the side panel (v0.8 redesign). Pure: evidence in,
 * display data out. The panel shows what a capture found the way a
 * design inspector would - real swatches, type specimens, the spacing
 * scale, the detected stack - so a peel is useful at a glance before
 * the Magic MD is ever opened. Nothing here is new evidence: it is a
 * view over styleSummary and recipeReport, which the MD already carries.
 */

export interface SwatchView {
  /** #rrggbb, uppercase. */
  hex: string;
  /** 0-100, or null when fully opaque. */
  alphaPct: number | null;
  /** The CSS value to paint the swatch with (the original string). */
  css: string;
  count: number;
}

export interface FontView {
  family: string;
  sizesPx: number[];
  weights: number[];
  count: number;
}

export interface StackItem {
  label: string;
  /** 1-3 for the recipe tables, 'component' for component code hits. */
  table: RecipeResult['table'];
}

export interface Insights {
  swatches: SwatchView[];
  fonts: FontView[];
  spacingPx: number[];
  radii: string[];
  shadows: string[];
  stack: StackItem[];
  componentHits: number;
  bundlesSearched: number;
  liveCalls: { all: number; matched: number } | null;
}

/** Parse rgb()/rgba() into hex + alpha; other strings pass through. */
export function parseColor(css: string): { hex: string; alphaPct: number | null } | null {
  const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(css.trim());
  if (match === null) {
    const hexForm = /^(#[0-9a-f]{6})(?: at (\d+)% opacity)?$/i.exec(css.trim());
    if (hexForm !== null && hexForm[1] !== undefined) {
      return { hex: hexForm[1].toUpperCase(), alphaPct: hexForm[2] !== undefined ? Number(hexForm[2]) : null };
    }
    return null;
  }
  const hex =
    '#' +
    [match[1], match[2], match[3]]
      .map((v) => Number(v).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
  const alpha = match[4] === undefined ? 1 : Number(match[4]);
  return { hex, alphaPct: alpha < 1 ? Math.round(alpha * 100) : null };
}

export function buildInsights(evidence: Evidence): Insights {
  const style = evidence.styleSummary;
  const swatches: SwatchView[] = [];
  const seen = new Set<string>();
  for (const entry of style.palette) {
    const parsed = parseColor(entry.color);
    if (parsed === null) continue;
    const key = `${parsed.hex}/${parsed.alphaPct ?? 100}`;
    if (seen.has(key)) continue;
    seen.add(key);
    swatches.push({ ...parsed, css: entry.color, count: entry.elementCount });
  }

  const report = evidence.recipeReport;
  const found = (report?.results ?? []).filter((r) => r.status === 'found');
  const stack = found
    .filter((r) => r.table !== 'component')
    .map((r) => ({ label: r.label.replace(/\s*\(.*\)$/, ''), table: r.table }));

  const watch = evidence.deepWatch;
  return {
    swatches,
    fonts: style.fonts.map((f) => ({
      family: f.family,
      sizesPx: f.sizesPx,
      weights: f.weights,
      count: f.elementCount,
    })),
    spacingPx: style.spacingScalePx,
    radii: style.radii,
    shadows: style.shadows,
    stack,
    componentHits: found.filter((r) => r.table === 'component').length,
    bundlesSearched: report?.filesFetched.length ?? 0,
    liveCalls: watch ? { all: watch.totals.allCalls, matched: watch.totals.relevantCalls } : null,
  };
}

/** Rough size of a text in tokens (4 chars per token), for the MD meta line. */
export function approxTokens(text: string): string {
  const tokens = Math.round(text.length / 4);
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k tokens` : `${tokens} tokens`;
}
