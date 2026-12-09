/**
 * Design System mode (v1.0): turn a whole-page style sample into a
 * token set, then write it out as
 *   - DESIGN.md  (Google Labs DESIGN.md spec, version alpha: YAML front
 *                 matter + the ten ordered prose sections)
 *   - SKILL.md   (an Agent Skill that teaches a coding agent to build in
 *                 this system)
 *   - tokens.json (W3C Design Tokens format)
 *   - tokens.css  (custom properties)
 *   - tailwind.preset.js
 *
 * Everything here is pure so it is unit-tested; scan.ts collects the
 * sample from the live page.
 */

export interface StyleSample {
  /** Text colour, weighted by visible text length. */
  text: Record<string, number>;
  /** Background colour, weighted by painted area (px²). */
  bg: Record<string, number>;
  border: Record<string, number>;
  /** "family|size|weight|lineHeight|letterSpacing|tag" -> weight. */
  type: Record<string, number>;
  radius: Record<string, number>;
  shadow: Record<string, number>;
  /** Padding / margin / gap values in px. */
  space: Record<string, number>;
  /** "duration|timing" -> count. */
  motion: Record<string, number>;
  /** :root custom properties the page declares (name -> value). */
  vars: Record<string, string>;
  components: ComponentSample[];
  page: { url: string; title: string; width: number; height: number; elements: number; framework: string[] };
  /** v1.1: values the page declares for dark mode (custom properties by name,
   *  plus "body:background-color" / "body:color"). */
  dark?: Record<string, string>;
  /** v1.1: every page URL merged into this sample. */
  pages?: string[];
}

export type StateName = 'hover' | 'focus' | 'active' | 'disabled';

export interface ComponentSample {
  kind: 'button' | 'button-secondary' | 'input' | 'link' | 'card' | 'chip' | 'nav';
  bg: string;
  text: string;
  border: string;
  radius: string;
  padding: string;
  height: string;
  font: string;
  shadow: string;
  /** v1.1: what changes on hover / focus / active / disabled (CSS property -> value). */
  states?: Partial<Record<StateName, Record<string, string>>>;
  /** v1.1: where it sat in the viewport, for the component screenshot. */
  rect?: { x: number; y: number; w: number; h: number };
}

export interface TypeLevel {
  name: string;
  fontFamily: string;
  fontSize: string;
  fontWeight: number;
  lineHeight: string;
  letterSpacing: string;
  weight: number;
}

export interface TokenSet {
  name: string;
  url: string;
  mode: 'light' | 'dark';
  colors: Record<string, string>;
  /** Extra palette entries in use order (beyond the named roles). */
  palette: { hex: string; share: number }[];
  typography: Record<string, TypeLevel>;
  fonts: string[];
  rounded: Record<string, string>;
  spacing: Record<string, string>;
  spacingBase: number;
  shadows: Record<string, string>;
  motion: Record<string, { duration: string; timingFunction: string }>;
  components: Record<string, Record<string, string>>;
  vars: Record<string, string>;
  facts: string[];
  /** v1.1: dark-mode values for the colour roles, when the site declares them. */
  colorsDark?: Record<string, string>;
  /** v1.1: the pages this system was measured on. */
  pages: string[];
}

// -- colour maths ---------------------------------------------------------

export function parseColor(c: string): { r: number; g: number; b: number; a: number } | null {
  const s = c.trim().toLowerCase();
  let m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/.exec(s);
  if (m) {
    const aRaw = m[4];
    const a = aRaw === undefined ? 1 : aRaw.endsWith('%') ? Number(aRaw.slice(0, -1)) / 100 : Number(aRaw);
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
  }
  m = /^#([0-9a-f]{3,8})$/.exec(s);
  if (m) {
    let h = m[1] as string;
    if (h.length === 3 || h.length === 4) h = [...h].map((x) => x + x).join('');
    const n = (i: number): number => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
  }
  if (s === 'white') return { r: 255, g: 255, b: 255, a: 1 };
  if (s === 'black') return { r: 0, g: 0, b: 0, a: 1 };
  return null;
}

export function hex(c: { r: number; g: number; b: number }): string {
  const h = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

export function luminance(c: { r: number; g: number; b: number }): number {
  const ch = (v: number): number => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
}

export function contrast(a: string, b: string): number {
  const ca = parseColor(a);
  const cb = parseColor(b);
  if (!ca || !cb) return 1;
  const la = luminance(ca);
  const lb = luminance(cb);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function chroma(c: { r: number; g: number; b: number }): number {
  return (Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)) / 255;
}

function dist(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): number {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

/** Merge near-identical colours (ΔRGB < 10) and drop transparent ones. */
export function clusterColors(weights: Record<string, number>): { hex: string; weight: number }[] {
  const out: { c: { r: number; g: number; b: number }; hex: string; weight: number }[] = [];
  const entries = Object.entries(weights).sort((x, y) => y[1] - x[1]);
  for (const [raw, w] of entries) {
    const c = parseColor(raw);
    if (!c || c.a < 0.5) continue;
    const near = out.find((o) => dist(o.c, c) < 10);
    if (near) near.weight += w;
    else out.push({ c, hex: hex(c), weight: w });
  }
  return out.sort((x, y) => y.weight - x.weight).map(({ hex: h, weight }) => ({ hex: h, weight }));
}

// -- helpers --------------------------------------------------------------

function top<T extends string>(rec: Record<T, number>, n = Infinity): [T, number][] {
  return (Object.entries(rec) as [T, number][]).sort((a, b) => b[1] - a[1]).slice(0, n);
}

function pxNum(v: string): number {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

function firstFamily(f: string): string {
  return (f.split(',')[0] ?? f).trim().replace(/^["']|["']$/g, '');
}

/** Base unit for spacing (8 or 4 usually) when at least 80% of values fit it;
 *  0 when the scale is irregular (no grid is claimed then). */
export function spacingBase(values: number[]): number {
  const v = values.filter((x) => x > 0 && x <= 128);
  if (v.length === 0) return 4;
  for (const base of [8, 4]) {
    const fit = v.filter((x) => x % base === 0).length / v.length;
    if (fit >= 0.8) return base;
  }
  return 0;
}

/** Fallback for pages where the live probe could not run: Chrome's untouched
 *  form-control font (13.33px on input/button/select/textarea). */
export function isUaFormType(key: string): boolean {
  const [family = '', size = '', , , , tag = ''] = key.split('|');
  if (!['input', 'button', 'select', 'textarea', 'option'].includes(tag)) return false;
  return Math.abs(pxNum(size) - 13.3) < 0.1 && /^(Arial|system-ui|-apple-system|"?Times New Roman"?|sans-serif|monospace)/i.test(family.trim());
}

const UA_BORDER = '#767676';
const UA_PADDINGS = new Set(['1px 2px', '1px 6px', '2px', '1px 0px', '0px 2px', '2px 3px']);

// -- merging pages (v1.1) ------------------------------------------------------

function addInto(into: Record<string, number>, from: Record<string, number>): void {
  for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v;
}

/** Several pages of one site become one sample: weights add up, the first
 *  good example of each component wins, every page URL is kept. */
export function mergeSamples(samples: StyleSample[]): StyleSample {
  const [first, ...rest] = samples;
  if (!first) throw new Error('mergeSamples needs at least one sample');
  const out: StyleSample = JSON.parse(JSON.stringify(first)) as StyleSample;
  out.pages = [...(first.pages ?? [first.page.url])];
  for (const s of rest) {
    for (const k of ['text', 'bg', 'border', 'type', 'radius', 'shadow', 'space', 'motion'] as const) addInto(out[k], s[k]);
    out.vars = { ...s.vars, ...out.vars };
    if (s.dark) out.dark = { ...s.dark, ...(out.dark ?? {}) };
    for (const c of s.components) {
      const have = out.components.find((x) => x.kind === c.kind);
      if (!have) out.components.push(c);
      else if (!have.states && c.states) have.states = c.states;
    }
    out.page.elements += s.page.elements;
    out.page.framework = [...new Set([...out.page.framework, ...s.page.framework])];
    for (const u of s.pages ?? [s.page.url]) if (!out.pages.includes(u)) out.pages.push(u);
  }
  return out;
}

/** Dark-mode values for each colour role, found through the custom property
 *  that holds the light value (pure). */
export function darkRoles(colors: Record<string, string>, vars: Record<string, string>, dark: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!dark || Object.keys(dark).length === 0) return undefined;
  const out: Record<string, string> = {};
  const lookup = (v: string): string | null => {
    const m = /^var\((--[\w-]+)/.exec(v.trim());
    if (m) return dark[m[1] as string] ?? vars[m[1] as string] ?? null;
    return v;
  };
  for (const [role, hexv] of Object.entries(colors)) {
    const c = parseColor(hexv);
    if (!c) continue;
    const name = Object.entries(vars).find(([n, v]) => dark[n] !== undefined && (() => {
      const pc = parseColor(v);
      return pc !== null && dist(pc, c) < 6;
    })())?.[0];
    let val = name ? dark[name] : undefined;
    if (!val && role === 'background') val = dark['body:background-color'];
    if (!val && role === 'on-background') val = dark['body:color'];
    if (!val) continue;
    const resolved = lookup(val);
    const pc = resolved ? parseColor(resolved) : null;
    if (pc) out[role] = hex(pc);
  }
  return Object.keys(out).length >= 2 ? out : undefined;
}

// -- scored rebuild (v1.1) -------------------------------------------------------

export interface RebuildScore {
  score: number;
  parts: { name: string; score: number; note: string }[];
}

function nearestColor(c: string, pool: string[]): number {
  const pc = parseColor(c);
  if (!pc) return 999;
  let best = 999;
  for (const p of pool) {
    const q = parseColor(p);
    if (q) best = Math.min(best, dist(pc, q));
  }
  return best;
}

/** Compare a rebuild's measured tokens with the source's: colours, type,
 *  spacing, shape and components, each scored 0-100, weighted. */
export function compareTokens(source: TokenSet, rebuild: TokenSet): RebuildScore {
  const parts: RebuildScore['parts'] = [];
  // Colours: every source role should have a close colour in the rebuild.
  const pool = [...Object.values(rebuild.colors), ...rebuild.palette.map((p) => p.hex)];
  const roles = Object.entries(source.colors);
  const off = roles.filter(([, v]) => nearestColor(v, pool) > 12);
  parts.push({ name: 'Colours', score: Math.round(100 * (1 - off.length / Math.max(1, roles.length))), note: off.length ? `Missing or off: ${off.map(([k, v]) => `${k} ${v}`).join(', ')}` : 'Every colour role is there.' });
  // Type: sizes and families.
  const srcSizes = new Set(Object.values(source.typography).map((t) => t.fontSize));
  const rbSizes = new Set(Object.values(rebuild.typography).map((t) => t.fontSize));
  const sizeHit = [...srcSizes].filter((x) => rbSizes.has(x)).length;
  const famOk = source.fonts[0] !== undefined && rebuild.fonts.some((f) => f.toLowerCase() === (source.fonts[0] as string).toLowerCase());
  const typeScore = Math.round(70 * (sizeHit / Math.max(1, srcSizes.size)) + (famOk ? 30 : 0));
  parts.push({ name: 'Typography', score: typeScore, note: `${sizeHit} of ${srcSizes.size} sizes match${famOk ? '' : `; main font should be ${source.fonts[0] ?? 'unknown'} (rebuild uses ${rebuild.fonts[0] ?? 'none'})`}.` });
  // Spacing.
  const ss = new Set(Object.values(source.spacing));
  const rs = new Set(Object.values(rebuild.spacing));
  const spHit = [...ss].filter((x) => rs.has(x)).length;
  parts.push({ name: 'Spacing', score: Math.round(100 * (spHit / Math.max(1, ss.size))), note: `${spHit} of ${ss.size} spacing steps match.` });
  // Shape.
  const sr = new Set(Object.values(source.rounded));
  const rr = new Set(Object.values(rebuild.rounded));
  const rHit = [...sr].filter((x) => rr.has(x)).length;
  parts.push({ name: 'Shape', score: sr.size === 0 ? 100 : Math.round(100 * (rHit / sr.size)), note: sr.size === 0 ? 'The source uses no radii.' : `${rHit} of ${sr.size} radii match.` });
  // Components: the primary button's colours and radius.
  const sb = source.components['button-primary'];
  const rb = rebuild.components['button-primary'];
  let compScore = 100;
  let compNote = 'No primary button in the source.';
  if (sb) {
    if (!rb) {
      compScore = 0;
      compNote = 'The rebuild has no filled primary button.';
    } else {
      const val = (t: TokenSet, v: string | undefined): string => {
        const m = /^\{colors\.([\w-]+)\}$/.exec(v ?? '');
        return m ? (t.colors[m[1] as string] ?? '') : (v ?? '');
      };
      const bgOk = nearestColor(val(source, sb['backgroundColor']), [val(rebuild, rb['backgroundColor'])]) <= 12;
      const radOk = (sb['rounded'] ?? '') === (rb['rounded'] ?? '') || source.rounded[(/\.([\w-]+)\}/.exec(sb['rounded'] ?? '')?.[1]) ?? ''] === rebuild.rounded[(/\.([\w-]+)\}/.exec(rb['rounded'] ?? '')?.[1]) ?? ''];
      compScore = (bgOk ? 60 : 0) + (radOk ? 40 : 0);
      compNote = `Primary button: colour ${bgOk ? 'matches' : 'differs'}, radius ${radOk ? 'matches' : 'differs'}.`;
    }
  }
  parts.push({ name: 'Components', score: compScore, note: compNote });
  const weights: Record<string, number> = { Colours: 0.3, Typography: 0.25, Spacing: 0.2, Shape: 0.1, Components: 0.15 };
  const score = Math.round(parts.reduce((sum, p) => sum + p.score * (weights[p.name] ?? 0), 0));
  return { score, parts };
}

// -- token building ------------------------------------------------------

const T_SIZES = ['xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl'];

export function buildTokens(sample: StyleSample): TokenSet {
  const facts: string[] = [];
  const bgs = clusterColors(sample.bg);
  const texts = clusterColors(sample.text);
  const borders = clusterColors(sample.border);

  const background = bgs[0]?.hex ?? '#ffffff';
  const bgC = parseColor(background) ?? { r: 255, g: 255, b: 255, a: 1 };
  const mode: 'light' | 'dark' = luminance(bgC) < 0.4 ? 'dark' : 'light';
  const onBackground = texts.find((t) => contrast(t.hex, background) >= 4.5)?.hex ?? (mode === 'dark' ? '#ffffff' : '#111111');
  // A surface role only when the page really has a second neutral plane.
  const surface = bgs.slice(1).find((b) => {
    const c = parseColor(b.hex);
    return c !== null && b.hex !== background && chroma(c) < 0.12 && dist(c, bgC) >= 3 && dist(c, bgC) < 60;
  })?.hex;
  const mainContrast = contrast(onBackground, background);
  const textMuted = texts.find((t) => t.hex !== onBackground && contrast(t.hex, background) >= 2.5 && contrast(t.hex, background) < mainContrast * 0.8 && chroma(parseColor(t.hex)!) < 0.15)?.hex;

  // Primary: the most-used saturated colour, with buttons as the strongest signal.
  const btn = sample.components.find((c) => c.kind === 'button');
  const btnBg = btn ? parseColor(btn.bg) : null;
  const saturated = [...bgs, ...texts, ...borders].filter((x) => chroma(parseColor(x.hex)!) >= 0.25);
  const satWeights = new Map<string, number>();
  for (const s of saturated) satWeights.set(s.hex, (satWeights.get(s.hex) ?? 0) + s.weight);
  let primary: string;
  if (btnBg && btnBg.a >= 0.5 && dist(btnBg, bgC) > 40) {
    primary = hex(btnBg);
    facts.push('Primary colour taken from the main call-to-action button.');
  } else if (satWeights.size > 0) {
    primary = [...satWeights.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    facts.push('Primary colour is the most-used saturated colour (no filled button found).');
  } else {
    primary = onBackground;
    facts.push('The page is monochrome: primary is the main text colour.');
  }
  const onPrimary = contrast('#ffffff', primary) >= contrast('#111111', primary) ? '#ffffff' : '#111111';
  const secondary = [...satWeights.keys()].find((h) => dist(parseColor(h)!, parseColor(primary)!) > 60);
  // rgb(118,118,118) is Chrome's untouched form-control border, not a site colour.
  const outline = borders.find((b) => b.hex !== UA_BORDER)?.hex;
  const colors: Record<string, string> = { primary, 'on-primary': onPrimary };
  if (secondary) colors['secondary'] = secondary;
  colors['background'] = background;
  colors['on-background'] = onBackground;
  if (surface) colors['surface'] = surface;
  if (textMuted) colors['on-surface-variant'] = textMuted;
  if (outline) colors['outline'] = outline;
  // Semantic colours by hue, when the page uses them.
  const hue = (h: string): number => {
    const c = parseColor(h)!;
    const max = Math.max(c.r, c.g, c.b);
    const min = Math.min(c.r, c.g, c.b);
    if (max === min) return 0;
    let x = 0;
    if (max === c.r) x = ((c.g - c.b) / (max - min)) % 6;
    else if (max === c.g) x = (c.b - c.r) / (max - min) + 2;
    else x = (c.r - c.g) / (max - min) + 4;
    return (x * 60 + 360) % 360;
  };
  for (const h of satWeights.keys()) {
    if (Object.values(colors).includes(h)) continue;
    const d = hue(h);
    if (!colors['error'] && (d < 12 || d > 348)) colors['error'] = h;
    else if (!colors['success'] && d > 95 && d < 160) colors['success'] = h;
    else if (!colors['warning'] && d > 30 && d < 55) colors['warning'] = h;
  }
  const used = new Set(Object.values(colors));
  const totalW = [...bgs, ...texts].reduce((s, x) => s + x.weight, 0) || 1;
  const palette = [...bgs, ...texts, ...borders]
    .filter((x) => !used.has(x.hex) && x.hex !== UA_BORDER)
    .filter((x, i, arr) => arr.findIndex((y) => y.hex === x.hex) === i)
    .slice(0, 12)
    .map((x) => ({ hex: x.hex, share: Math.round((x.weight / totalW) * 1000) / 10 }));

  // Typography: group by size, name by role.
  const levels: TypeLevel[] = [];
  for (const [key, w] of top(sample.type, 60)) {
    if (isUaFormType(key)) continue;
    const [family = '', size = '16px', weight = '400', lh = 'normal', ls = 'normal'] = key.split('|');
    const existing = levels.find((l) => l.fontSize === size && l.fontWeight === Number(weight));
    if (existing) {
      existing.weight += w;
      continue;
    }
    const sizePx = pxNum(size);
    const lhNum = lh === 'normal' ? 'normal' : pxNum(lh) > 0 && sizePx > 0 ? String(Math.round((pxNum(lh) / sizePx) * 100) / 100) : lh;
    levels.push({
      name: '',
      fontFamily: firstFamily(family),
      fontSize: `${Math.round(sizePx * 10) / 10}px`,
      fontWeight: Number(weight) || 400,
      lineHeight: lhNum,
      letterSpacing: ls === 'normal' ? '0px' : ls,
      weight: w,
    });
  }
  const bodyLevel = [...levels].sort((a, b) => b.weight - a.weight)[0];
  const bodySize = bodyLevel ? pxNum(bodyLevel.fontSize) : 16;
  const kept = levels
    .filter((l) => l.weight >= (bodyLevel?.weight ?? 0) * 0.01)
    .sort((a, b) => pxNum(b.fontSize) - pxNum(a.fontSize))
    .slice(0, 12);
  const typography: Record<string, TypeLevel> = {};
  let d = 0;
  let b = 0;
  let l = 0;
  for (const lv of kept) {
    const s = pxNum(lv.fontSize);
    let name: string;
    if (lv === bodyLevel) name = 'body-md';
    else if (s >= Math.max(bodySize * 2, 32)) name = `display-${['lg', 'md', 'sm'][d++] ?? `x${d}`}`;
    else if (s >= bodySize * 1.2) name = `headline-${['lg', 'md', 'sm', 'xs'][l++] ?? `x${l}`}`;
    else if (s > bodySize) name = 'body-lg';
    else if (lv.fontWeight >= 600 && s <= bodySize) name = `label-${['lg', 'md', 'sm'][b++] ?? `x${b}`}`;
    else name = s < bodySize - 1 ? 'body-sm' : 'body-md-alt';
    if (typography[name]) name = `${name}-${Object.keys(typography).length}`;
    typography[name] = { ...lv, name };
  }
  const fonts = [...new Set(kept.map((k) => k.fontFamily))].slice(0, 4);

  // Radius scale.
  const radii = top(sample.radius)
    .map(([r, w]) => [pxNum(r), w] as const)
    .filter(([r]) => r > 0);
  const radiusVals = [...new Set(radii.filter(([, w]) => w >= 2 || radii.length < 5).map(([r]) => (r >= 999 ? 9999 : r)))]
    .sort((x, y) => x - y)
    .slice(0, 6);
  const rounded: Record<string, string> = {};
  const rNames = ['sm', 'md', 'lg', 'xl', '2xl'];
  let ri = 0;
  for (const r of radiusVals) {
    if (r >= 9999) rounded['full'] = '9999px';
    else rounded[rNames[ri++] ?? `x${ri}`] = `${r}px`;
  }

  // Spacing scale.
  const spaceVals = top(sample.space)
    .map(([v, w]) => [pxNum(v), w] as const)
    .filter(([v, w]) => v > 0 && v <= 160 && w >= 2 && (v >= 4 || w >= 10));
  const base = spacingBase(spaceVals.map(([v]) => v));
  const scale = [...new Set(spaceVals.map(([v]) => v))].sort((x, y) => x - y).slice(0, 10);
  const spacing: Record<string, string> = {};
  scale.forEach((v, i) => {
    spacing[T_SIZES[i] ?? `s${i}`] = `${v}px`;
  });
  const fitPct = (b: number): number => Math.round((spaceVals.filter(([v]) => v % b === 0).length / Math.max(1, spaceVals.length)) * 100);
  if (base > 0) facts.push(`Spacing sits on a ${base}px grid (${fitPct(base)}% of values fit).`);
  else facts.push(`Spacing is irregular: no 4px or 8px grid (${fitPct(4)}% of values are multiples of 4). Reuse the scale values as they are.`);

  // Shadows -> elevation levels.
  const shadows: Record<string, string> = {};
  top(sample.shadow, 4).forEach(([s], i) => {
    shadows[`level-${i + 1}`] = s;
  });

  // Motion.
  const motion: Record<string, { duration: string; timingFunction: string }> = {};
  top(sample.motion, 3).forEach(([k], i) => {
    const [duration = '200ms', timingFunction = 'ease'] = k.split('|');
    motion[['standard', 'emphasized', 'subtle'][i] ?? `m${i}`] = { duration, timingFunction };
  });

  // Components, with token references where the value matches a token.
  const ref = (group: Record<string, string>, groupName: string, v: string, prefer: string[] = []): string => {
    const c = parseColor(v);
    const entries = Object.entries(group).sort(([a], [b]) => {
      const ia = prefer.indexOf(a);
      const ib = prefer.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    const key = entries.find(([, x]) => {
      if (c && parseColor(x)) return dist(parseColor(x)!, c) < 6;
      return x === v;
    })?.[0];
    return key ? `{${groupName}.${key}}` : c ? hex(c) : v;
  };
  const components: Record<string, Record<string, string>> = {};
  for (const cs of sample.components) {
    const name = cs.kind === 'button' ? 'button-primary' : cs.kind;
    if (components[name]) continue;
    const comp: Record<string, string> = {};
    const bg = parseColor(cs.bg);
    if (bg && bg.a >= 0.5) comp['backgroundColor'] = ref(colors, 'colors', cs.bg, ['background', 'surface', 'primary', 'secondary']);
    if (cs.text) comp['textColor'] = ref(colors, 'colors', cs.text, ['on-primary', 'on-background', 'on-surface-variant'].filter((k) => (k === 'on-primary') === (comp['backgroundColor'] === '{colors.primary}')));
    if (cs.radius && pxNum(cs.radius) > 0) comp['rounded'] = ref(rounded, 'rounded', `${pxNum(cs.radius) >= 999 ? 9999 : pxNum(cs.radius)}px`);
    if (cs.padding && !UA_PADDINGS.has(cs.padding)) comp['padding'] = cs.padding;
    if (cs.height) comp['height'] = cs.height;
    const tl = Object.values(typography).find((t) => `${t.fontSize}|${t.fontWeight}` === cs.font);
    if (tl) comp['typography'] = `{typography.${tl.name}}`;
    if (cs.border && cs.border !== 'none' && !/(inset|outset)/.test(cs.border) && !/rgb\(118, 118, 118\)/.test(cs.border)) comp['border'] = cs.border;
    if (cs.shadow && cs.shadow !== 'none') comp['shadow'] = cs.shadow;
    components[name] = comp;
    // Spec convention: variants are their own entries, e.g. button-primary-hover.
    for (const [state, decl] of Object.entries(cs.states ?? {})) {
      const v: Record<string, string> = {};
      if (decl['background-color']) v['backgroundColor'] = ref(colors, 'colors', decl['background-color'], ['primary', 'secondary', 'background', 'surface']);
      if (decl['color']) v['textColor'] = ref(colors, 'colors', decl['color'], ['on-primary', 'on-background']);
      if (decl['border-color']) v['borderColor'] = ref(colors, 'colors', decl['border-color']);
      for (const k of ['box-shadow', 'outline', 'opacity', 'transform', 'text-decoration'] as const) if (decl[k]) v[k.replace(/-(\w)/g, (_m, ch: string) => ch.toUpperCase())] = decl[k] as string;
      if (Object.keys(v).length > 0) components[`${name}-${state}`] = v;
    }
  }

  if (sample.page.framework.length > 0) facts.push(`Built with ${sample.page.framework.join(', ')}.`);
  const pageCount = (sample.pages ?? [sample.page.url]).length;
  if (pageCount > 1) facts.push(`Merged from ${pageCount} pages of the site.`);
  if (sample.dark && Object.keys(sample.dark).length > 0) facts.push('The site declares a dark theme; dark values are listed under Colors.');
  const varCount = Object.keys(sample.vars).length;
  if (varCount > 0) facts.push(`The page declares ${varCount} CSS custom properties on :root; the original names are kept in tokens.json under "source".`);

  let name = sample.page.title.split(/[|\-–—:·]/)[0]?.trim() || 'Site';
  try {
    if (!name || name.length > 40) name = new URL(sample.page.url).host.replace(/^www\./, '');
  } catch {
    // keep
  }
  return {
    name,
    url: sample.page.url,
    mode,
    colors,
    palette,
    typography,
    fonts,
    rounded,
    spacing,
    spacingBase: base,
    shadows,
    motion,
    components,
    vars: sample.vars,
    facts,
    ...(colorsDarkOf(colors, sample) ?? {}),
    pages: sample.pages ?? [sample.page.url],
  };
}

function colorsDarkOf(colors: Record<string, string>, sample: StyleSample): { colorsDark: Record<string, string> } | null {
  const d = darkRoles(colors, sample.vars, sample.dark);
  return d ? { colorsDark: d } : null;
}

// -- writers ----------------------------------------------------------------

function y(v: string | number): string {
  if (typeof v === 'number') return String(v);
  return /^[\w.-]+$/.test(v) && !/^\d/.test(v) ? v : JSON.stringify(v);
}

export function toDesignMd(t: TokenSet, when = new Date().toISOString()): string {
  const L: string[] = ['---', 'version: alpha', `name: ${y(t.name)}`];
  L.push(`description: ${y(`Design system extracted by Peel It from ${t.url} on ${when.slice(0, 10)}.`)}`);
  L.push('colors:');
  for (const [k, v] of Object.entries(t.colors)) L.push(`  ${k}: ${y(v)}`);
  L.push('typography:');
  for (const [k, v] of Object.entries(t.typography)) {
    L.push(`  ${k}:`);
    L.push(`    fontFamily: ${y(v.fontFamily)}`);
    L.push(`    fontSize: ${v.fontSize}`);
    L.push(`    fontWeight: ${v.fontWeight}`);
    L.push(`    lineHeight: ${y(v.lineHeight)}`);
    if (v.letterSpacing !== '0px') L.push(`    letterSpacing: ${y(v.letterSpacing)}`);
  }
  if (Object.keys(t.rounded).length > 0) {
    L.push('rounded:');
    for (const [k, v] of Object.entries(t.rounded)) L.push(`  ${k}: ${v}`);
  }
  if (Object.keys(t.spacing).length > 0) {
    L.push('spacing:');
    for (const [k, v] of Object.entries(t.spacing)) L.push(`  ${y(k)}: ${v}`);
  }
  if (Object.keys(t.motion).length > 0) {
    L.push('motion:');
    for (const [k, v] of Object.entries(t.motion)) {
      L.push(`  ${k}:`);
      L.push(`    duration: ${y(v.duration)}`);
      L.push(`    timingFunction: ${y(v.timingFunction)}`);
    }
  }
  if (Object.keys(t.components).length > 0) {
    L.push('components:');
    for (const [k, v] of Object.entries(t.components)) {
      const props = Object.entries(v).filter(([p]) => ['backgroundColor', 'textColor', 'typography', 'rounded', 'padding', 'size', 'height', 'width'].includes(p));
      if (props.length === 0) continue;
      L.push(`  ${k}:`);
      for (const [p, val] of props) L.push(`    ${p}: ${y(val)}`);
    }
  }
  L.push('---', '');
  L.push(`# ${t.name}`, '');
  L.push('## Overview', '');
  L.push(
    `A ${t.mode} interface set in ${t.fonts.join(', ') || 'the system font'}${t.pages.length > 1 ? `, measured across ${t.pages.length} pages` : ''}. ${t.facts.join(' ')} Every value below was measured from the live page, not guessed; when a token is missing, the page did not use it often enough to count.`,
    '',
  );
  L.push('## Colors', '');
  for (const [k, v] of Object.entries(t.colors)) L.push(`- **${k}** \`${v}\``);
  if (t.palette.length > 0) {
    L.push('', 'Other colours in use (share of painted area and text):', '');
    for (const p of t.palette) L.push(`- \`${p.hex}\` ${p.share}%`);
  }
  if (t.colorsDark) {
    L.push('', '### Dark mode', '', 'The site switches these roles in its dark theme:', '');
    for (const [k, v] of Object.entries(t.colorsDark)) L.push(`- **${k}** \`${t.colors[k] ?? ''}\` → \`${v}\``);
  }
  const bg = t.colors['background'] ?? '#ffffff';
  const fg = t.colors['on-background'] ?? '#000000';
  L.push('', `Body text on background has a contrast of ${contrast(fg, bg).toFixed(1)}:1; primary on its text colour ${contrast(t.colors['primary'] ?? fg, t.colors['on-primary'] ?? bg).toFixed(1)}:1.`, '');
  L.push('## Typography', '');
  L.push('| Level | Family | Size | Weight | Line height |', '|---|---|---|---|---|');
  for (const v of Object.values(t.typography)) L.push(`| ${v.name} | ${v.fontFamily} | ${v.fontSize} | ${v.fontWeight} | ${v.lineHeight} |`);
  L.push('');
  L.push('## Layout', '');
  L.push(`${t.spacingBase > 0 ? `Spacing follows a ${t.spacingBase}px base unit.` : 'Spacing is irregular (no 4px or 8px grid); use the scale values as they are.'} Scale: ${Object.values(t.spacing).join(', ') || 'not enough samples'}.`, '');
  if (Object.keys(t.shadows).length > 0) {
    L.push('## Elevation & Depth', '');
    for (const [k, v] of Object.entries(t.shadows)) L.push(`- **${k}** \`${v}\``);
    L.push('');
  }
  L.push('## Shapes', '');
  L.push(Object.keys(t.rounded).length > 0 ? `Corner radii: ${Object.entries(t.rounded).map(([k, v]) => `${k} ${v}`).join(', ')}.` : 'Square corners throughout.', '');
  if (Object.keys(t.motion).length > 0) {
    L.push('## Motion', '');
    for (const [k, v] of Object.entries(t.motion)) L.push(`- **${k}** ${v.duration} \`${v.timingFunction}\``);
    L.push('');
  }
  if (Object.keys(t.components).length > 0) {
    L.push('## Components', '');
    for (const [k, v] of Object.entries(t.components)) {
      L.push(`### ${k}`, '');
      for (const [p, val] of Object.entries(v)) L.push(`- ${p}: \`${val}\``);
      L.push('');
    }
  }
  L.push("## Do's and Don'ts", '');
  L.push(`- Do use \`{colors.primary}\` for the one main action on a screen; it is reserved for that on the source page.`);
  L.push(t.spacingBase > 0 ? `- Do keep spacing on the ${t.spacingBase}px grid.` : `- Do reuse the spacing scale values (${Object.values(t.spacing).slice(0, 5).join(', ')}); the site has no strict grid.`);
  if (t.fonts.length > 0) L.push(`- Do set text in ${t.fonts[0]}; don't introduce a new typeface.`);
  L.push("- Don't invent colours: pick from the palette above, or derive tints from it.");
  if (Object.keys(t.rounded).length > 0) L.push(`- Don't mix radii outside the scale (${Object.values(t.rounded).join(', ')}).`);
  L.push('');
  return L.join('\n');
}

export function toSkillMd(t: TokenSet): string {
  const slug = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'site';
  return [
    '---',
    `name: ${slug}-design-system`,
    `description: Build UI that matches the ${t.name} design system (colours, type, spacing, radii, components). Use when creating or restyling any screen, component or page for ${t.name}.`,
    '---',
    '',
    `# ${t.name} design system`,
    '',
    'Follow DESIGN.md in this folder. It holds every token as YAML front matter plus the rationale. Rules:',
    '',
    '1. Read DESIGN.md before writing any UI code.',
    '2. Use tokens, never raw values: CSS custom properties from tokens.css, or the Tailwind preset in tailwind.preset.js.',
    `3. Primary actions use \`--color-primary\` (${t.colors['primary']}) with \`--color-on-primary\` text. Only one per screen.`,
    t.spacingBase > 0 ? `4. Spacing: multiples of ${t.spacingBase}px only.` : `4. Spacing: pick from the scale (${Object.values(t.spacing).join(', ')}); there is no strict grid.`,
    `5. Type: ${Object.values(t.typography)
      .slice(0, 4)
      .map((v) => `${v.name} ${v.fontSize}/${v.fontWeight}`)
      .join(', ')}.`,
    '6. Check text contrast is at least 4.5:1 against its background.',
    '7. When a needed token is missing, derive it from the closest one and say so in your answer.',
    '',
    '## Files',
    '',
    '- `DESIGN.md`: the spec (Google DESIGN.md format, version alpha).',
    '- `tokens.json`: W3C design tokens.',
    '- `tokens.css`: CSS custom properties, light mode on :root.',
    '- `tailwind.preset.js`: `presets: [require("./tailwind.preset.js")]`.',
    '- `palette.png`: a swatch sheet for quick visual reference.',
    '',
    `Source: ${t.url}`,
    '',
  ].join('\n');
}

export function toTokensJson(t: TokenSet): string {
  const out: Record<string, unknown> = {
    $description: `Extracted by Peel It from ${t.url}`,
    color: Object.fromEntries(Object.entries(t.colors).map(([k, v]) => [k, { $type: 'color', $value: v }])),
    typography: Object.fromEntries(
      Object.entries(t.typography).map(([k, v]) => [
        k,
        {
          $type: 'typography',
          $value: { fontFamily: v.fontFamily, fontSize: v.fontSize, fontWeight: v.fontWeight, lineHeight: v.lineHeight, letterSpacing: v.letterSpacing },
        },
      ]),
    ),
    radius: Object.fromEntries(Object.entries(t.rounded).map(([k, v]) => [k, { $type: 'dimension', $value: v }])),
    spacing: Object.fromEntries(Object.entries(t.spacing).map(([k, v]) => [k, { $type: 'dimension', $value: v }])),
    shadow: Object.fromEntries(Object.entries(t.shadows).map(([k, v]) => [k, { $type: 'shadow', $value: v }])),
    duration: Object.fromEntries(Object.entries(t.motion).map(([k, v]) => [k, { $type: 'duration', $value: v.duration }])),
  };
  if (t.colorsDark) out['color-dark'] = Object.fromEntries(Object.entries(t.colorsDark).map(([k, v]) => [k, { $type: 'color', $value: v }]));
  if (t.pages.length > 1) out['$pages'] = t.pages;
  if (Object.keys(t.vars).length > 0) out['source'] = { $description: 'Custom properties declared on :root by the page', ...t.vars };
  return JSON.stringify(out, null, 2);
}

export function toCssVars(t: TokenSet): string {
  const L = [`/* ${t.name} tokens - extracted by Peel It from ${t.url} */`, ':root {'];
  for (const [k, v] of Object.entries(t.colors)) L.push(`  --color-${k}: ${v};`);
  for (const [k, v] of Object.entries(t.typography)) {
    L.push(`  --font-${k}: ${v.fontWeight} ${v.fontSize}/${v.lineHeight} ${JSON.stringify(v.fontFamily)}, system-ui, sans-serif;`);
  }
  for (const [k, v] of Object.entries(t.rounded)) L.push(`  --radius-${k}: ${v};`);
  for (const [k, v] of Object.entries(t.spacing)) L.push(`  --space-${k}: ${v};`);
  for (const [k, v] of Object.entries(t.shadows)) L.push(`  --shadow-${k}: ${v};`);
  for (const [k, v] of Object.entries(t.motion)) L.push(`  --motion-${k}: ${v.duration} ${v.timingFunction};`);
  L.push('}', '');
  if (t.colorsDark) {
    L.push('@media (prefers-color-scheme: dark) {', '  :root {');
    for (const [k, v] of Object.entries(t.colorsDark)) L.push(`    --color-${k}: ${v};`);
    L.push('  }', '}', '');
  }
  return L.join('\n');
}

export function toTailwindPreset(t: TokenSet): string {
  const obj = {
    theme: {
      extend: {
        colors: t.colors,
        fontFamily: Object.fromEntries(t.fonts.map((f, i) => [i === 0 ? 'sans' : `alt${i}`, [f, 'system-ui', 'sans-serif']])),
        fontSize: Object.fromEntries(
          Object.values(t.typography).map((v) => [v.name, [v.fontSize, { lineHeight: v.lineHeight, fontWeight: String(v.fontWeight) }]]),
        ),
        borderRadius: t.rounded,
        spacing: t.spacing,
        boxShadow: t.shadows,
      },
    },
  };
  return `/** ${t.name} - Tailwind preset extracted by Peel It from ${t.url} */\nmodule.exports = ${JSON.stringify(obj, null, 2)};\n`;
}
