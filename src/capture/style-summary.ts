import type { StyleSummary } from '../shared/evidence';
import { colorToHex, gradientToHex, type MeasuredElement } from './visual-spec';

/**
 * Section 2.4 style and token summary: aggregate the fonts, colours,
 * spacing scale, radii and shadows actually used by the measured
 * elements, so the MD can hand a reader the region's design tokens.
 * Pure aggregation over plain measured data.
 */

const TRANSPARENT = new Set(['rgba(0, 0, 0, 0)', 'transparent']);
const MAX_PALETTE_ENTRIES = 16;
const MAX_SHADOWS = 5;

export function summarizeStyles(elements: MeasuredElement[]): StyleSummary {
  // Fonts, grouped by family from text-bearing elements.
  const fontMap = new Map<
    string,
    { sizes: Set<number>; weights: Set<number>; count: number }
  >();
  for (const el of elements) {
    if (el.text === '') continue;
    const entry =
      fontMap.get(el.fontFamily) ??
      { sizes: new Set<number>(), weights: new Set<number>(), count: 0 };
    entry.sizes.add(Math.round(el.fontSizePx));
    entry.weights.add(el.fontWeight);
    entry.count += 1;
    fontMap.set(el.fontFamily, entry);
  }
  const fonts = [...fontMap.entries()]
    .map(([family, entry]) => ({
      family,
      sizesPx: [...entry.sizes].sort((a, b) => a - b),
      weights: [...entry.weights].sort((a, b) => a - b),
      elementCount: entry.count,
    }))
    .sort((a, b) => b.elementCount - a.elementCount || a.family.localeCompare(b.family));

  // Palette: text colours plus non-transparent backgrounds.
  const paletteMap = new Map<string, number>();
  const addColor = (color: string) => {
    if (TRANSPARENT.has(color) || color === '') return;
    // v0.9.0 (gap 9): one colour format everywhere in the file - hex,
    // with alpha written out - the same strings the Visual Spec uses.
    const hex = colorToHex(color);
    paletteMap.set(hex, (paletteMap.get(hex) ?? 0) + 1);
  };
  for (const el of elements) {
    addColor(el.color);
    addColor(el.backgroundColor);
  }
  const palette = [...paletteMap.entries()]
    .map(([color, elementCount]) => ({ color, elementCount }))
    .sort(
      (a, b) =>
        b.elementCount - a.elementCount || a.color.localeCompare(b.color),
    )
    .slice(0, MAX_PALETTE_ENTRIES);

  const spacing = new Set<number>();
  for (const el of elements) {
    for (const v of el.paddingPx) if (v > 0) spacing.add(Math.round(v));
  }

  const radii = [
    ...new Set(elements.map((el) => el.borderRadius).filter((r) => r !== '' && r !== '0px')),
  ].sort();

  const shadows = [
    ...new Set(elements.map((el) => el.boxShadow).filter((s) => s !== '' && s !== 'none')),
  ].slice(0, MAX_SHADOWS);

  const gradients = [
    ...new Set(
      elements
        .map((el) => el.gradient ?? null)
        .filter((g): g is string => g !== null)
        .map(gradientToHex),
    ),
  ].slice(0, 6);

  return {
    fonts,
    palette,
    gradients,
    spacingScalePx: [...spacing].sort((a, b) => a - b),
    radii,
    shadows,
  };
}
