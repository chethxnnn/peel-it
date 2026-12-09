import { cssRadius } from '../shared/radius';
import type { DesignDetail } from '../shared/evidence';
import { styleOf } from './deep-dom';
import { scrubImageUrl, colorToHex, gradientToHex } from './visual-spec';

/**
 * v0.9.0 - the design-detail pass. Closes the four biggest fidelity
 * gaps of the audit plus the token gap:
 *
 *   gap 1  layout rules: flex / grid / gap / margins / borders /
 *          line-height / letter-spacing per container and text node
 *   gap 2  states: :hover, :focus, :active (and friends) rules that
 *          target the captured elements, transitions, @keyframes
 *   gap 3  ::before / ::after content and styles
 *   gap 6  CSS custom properties used by the region (resolved) and
 *          the @font-face sources of the fonts it uses
 *
 * Stylesheets the page cannot read (cross-origin) are fetched by the
 * service worker and parsed locally with a constructable stylesheet,
 * so states and tokens come through on CDN-hosted CSS too.
 */

const MAX_LAYOUT = 90;
const MAX_TYPE = 60;
const MAX_STATES = 70;
const MAX_PSEUDO = 40;
const MAX_VARS = 80;
const MAX_ROOT_VARS = 120;
const MAX_KEYFRAMES = 12;
const MAX_TRANSITIONS = 40;
const MAX_MATCH_CALLS = 40000;
const STATE_PATTERN =
  /:(focus-visible|focus-within|focus|hover|active|visited|disabled|checked|placeholder-shown|invalid|target)(?![\w-])/;
const STATE_STRIP =
  /:(focus-visible|focus-within|focus|hover|active|visited|disabled|checked|placeholder-shown|invalid|target)(?![\w-])/g;

export type CssFetcher = (urls: string[]) => Promise<{ url: string; text: string }[]>;

export function labelOf(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = el.id !== '' ? `#${el.id}` : '';
  const classes = [...el.classList].slice(0, 3).map((c) => `.${c}`).join('');
  let text = '';
  for (const node of el.childNodes) if (node.nodeType === 3) text += node.textContent ?? '';
  text = text.replace(/\s+/g, ' ').trim().slice(0, 28);
  return `${tag}${id}${classes}${text !== '' ? ` "${text}"` : ''}`;
}

function nonZeroBox(top: string, right: string, bottom: string, left: string): string | null {
  const vals = [top, right, bottom, left];
  if (vals.every((v) => v === '0px')) return null;
  if (vals.every((v) => v === top)) return top;
  if (top === bottom && right === left) return `${top} ${right}`;
  return vals.join(' ');
}

function hexify(value: string): string {
  return gradientToHex(value);
}

export function layoutLine(el: Element, cs: CSSStyleDeclaration): string | null {
  const parts: string[] = [];
  const display = cs.display;
  const isFlex = display.includes('flex');
  const isGrid = display.includes('grid');
  const boxed =
    cs.paddingTop !== '0px' ||
    cs.paddingLeft !== '0px' ||
    cs.borderTopWidth !== '0px' ||
    cs.borderRadius !== '0px' ||
    (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') ||
    cs.backgroundImage !== 'none';
  const isContainer = el.children.length > 0 || isFlex || isGrid || boxed;
  if (!isContainer && cs.position === 'static') return null;
  parts.push(`display:${display}`);
  if (isFlex) {
    parts.push(`flex-direction:${cs.flexDirection}`);
    if (cs.flexWrap !== 'nowrap') parts.push(`flex-wrap:${cs.flexWrap}`);
    if (cs.justifyContent !== 'normal' && cs.justifyContent !== 'flex-start') parts.push(`justify-content:${cs.justifyContent}`);
    if (cs.alignItems !== 'normal' && cs.alignItems !== 'stretch') parts.push(`align-items:${cs.alignItems}`);
  }
  if (isGrid) {
    if (cs.gridTemplateColumns !== 'none') parts.push(`grid-template-columns:${cs.gridTemplateColumns}`);
    if (cs.gridTemplateRows !== 'none') parts.push(`grid-template-rows:${cs.gridTemplateRows}`);
    if (cs.gridAutoFlow !== 'row') parts.push(`grid-auto-flow:${cs.gridAutoFlow}`);
    if (cs.justifyItems !== 'normal' && cs.justifyItems !== 'legacy') parts.push(`justify-items:${cs.justifyItems}`);
    if (cs.alignItems !== 'normal') parts.push(`align-items:${cs.alignItems}`);
  }
  if ((isFlex || isGrid) && cs.rowGap !== 'normal' && cs.rowGap !== '0px') {
    parts.push(cs.rowGap === cs.columnGap ? `gap:${cs.rowGap}` : `gap:${cs.rowGap} ${cs.columnGap}`);
  } else if ((isFlex || isGrid) && cs.columnGap !== 'normal' && cs.columnGap !== '0px') {
    parts.push(`column-gap:${cs.columnGap}`);
  }
  const parentDisplay = el.parentElement ? styleOf(el.parentElement).display : '';
  if (parentDisplay.includes('flex')) {
    const flex = `${cs.flexGrow} ${cs.flexShrink} ${cs.flexBasis}`;
    if (flex !== '0 1 auto') parts.push(`flex:${flex}`);
    if (cs.alignSelf !== 'auto') parts.push(`align-self:${cs.alignSelf}`);
  }
  if (parentDisplay.includes('grid')) {
    if (cs.gridColumnStart !== 'auto' || cs.gridColumnEnd !== 'auto') parts.push(`grid-column:${cs.gridColumnStart} / ${cs.gridColumnEnd}`);
    if (cs.gridRowStart !== 'auto' || cs.gridRowEnd !== 'auto') parts.push(`grid-row:${cs.gridRowStart} / ${cs.gridRowEnd}`);
  }
  const padding = nonZeroBox(cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft);
  if (padding) parts.push(`padding:${padding}`);
  const margin = nonZeroBox(cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft);
  if (margin) parts.push(`margin:${margin}`);
  const bw = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth];
  if (bw.some((w) => w !== '0px')) {
    if (bw.every((w) => w === bw[0]) && cs.borderTopStyle !== 'none') {
      parts.push(`border:${bw[0]} ${cs.borderTopStyle} ${colorToHex(cs.borderTopColor)}`);
    } else {
      const sides = ['top', 'right', 'bottom', 'left'] as const;
      sides.forEach((side, i) => {
        const w = bw[i];
        const style = cs.getPropertyValue(`border-${side}-style`);
        if (w !== '0px' && style !== 'none') {
          parts.push(`border-${side}:${w} ${style} ${colorToHex(cs.getPropertyValue(`border-${side}-color`))}`);
        }
      });
    }
  }
  if (cs.borderRadius !== '0px') parts.push(`border-radius:${cssRadius(cs.borderRadius)}`);
  if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') {
    parts.push(`background-color:${colorToHex(cs.backgroundColor)}`);
  }
  if (cs.boxShadow !== 'none') parts.push(`box-shadow:${hexify(cs.boxShadow)}`);
  if (cs.position !== 'static') {
    parts.push(`position:${cs.position}`);
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      const v = cs.getPropertyValue(side);
      if (v !== 'auto' && !(cs.position === 'relative' && v === '0px')) parts.push(`${side}:${v}`);
    }
    if (cs.zIndex !== 'auto') parts.push(`z-index:${cs.zIndex}`);
  }
  if (cs.overflow !== 'visible') parts.push(`overflow:${cs.overflow}`);
  if (cs.maxWidth !== 'none') parts.push(`max-width:${cs.maxWidth}`);
  if (cs.minHeight !== 'auto' && cs.minHeight !== '0px') parts.push(`min-height:${cs.minHeight}`);
  if (cs.boxSizing !== 'content-box') parts.push(`box-sizing:${cs.boxSizing}`);
  if (cs.opacity !== '1') parts.push(`opacity:${cs.opacity}`);
  if (cs.transform !== 'none') parts.push(`transform:${cs.transform}`);
  if (cs.backgroundImage !== 'none') {
    parts.push(
      /gradient\(/.test(cs.backgroundImage)
        ? `background:${hexify(cs.backgroundImage)}`
        : `background-image:${scrubImageUrl(/url\(["']?([^"')]+)/.exec(cs.backgroundImage)?.[1] ?? '')}`,
    );
  }
  if (cs.backdropFilter && cs.backdropFilter !== 'none') parts.push(`backdrop-filter:${cs.backdropFilter}`);
  if (cs.filter !== 'none') parts.push(`filter:${cs.filter}`);
  const rect = el.getBoundingClientRect();
  parts.push(`box ${Math.round(rect.width)}x${Math.round(rect.height)}`);
  return parts.join('; ');
}

export function typeLine(cs: CSSStyleDeclaration): string {
  const parts: string[] = [
    `font:${cs.fontStyle !== 'normal' ? `${cs.fontStyle} ` : ''}${cs.fontWeight} ${cs.fontSize}/${cs.lineHeight} ${cs.fontFamily.split(',')[0]?.trim() ?? ''}`,
  ];
  if (cs.letterSpacing !== 'normal' && cs.letterSpacing !== '0px') parts.push(`letter-spacing:${cs.letterSpacing}`);
  if (cs.textTransform !== 'none') parts.push(`text-transform:${cs.textTransform}`);
  if (cs.textAlign !== 'start' && cs.textAlign !== 'left') parts.push(`text-align:${cs.textAlign}`);
  if (!cs.textDecorationLine.startsWith('none')) parts.push(`text-decoration:${cs.textDecorationLine}`);
  if (cs.whiteSpace !== 'normal') parts.push(`white-space:${cs.whiteSpace}`);
  if (cs.textOverflow === 'ellipsis') parts.push('text-overflow:ellipsis');
  const clamp = cs.getPropertyValue('-webkit-line-clamp');
  if (clamp !== '' && clamp !== 'none') parts.push(`line-clamp:${clamp}`);
  parts.push(`color:${colorToHex(cs.color)}`);
  return parts.join('; ');
}

function pseudoFact(el: Element, which: '::before' | '::after'): string | null {
  const cs = styleOf(el, which);
  const content = cs.content;
  if (content === 'none' || content === 'normal' || content === '') return null;
  const parts: string[] = [`content:${content.length > 80 ? `${content.slice(0, 80)}...` : content}`];
  parts.push(`display:${cs.display}`);
  if (cs.position !== 'static') {
    parts.push(`position:${cs.position}`);
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      const v = cs.getPropertyValue(side);
      if (v !== 'auto') parts.push(`${side}:${v}`);
    }
  }
  if (cs.width !== 'auto') parts.push(`width:${cs.width}`);
  if (cs.height !== 'auto') parts.push(`height:${cs.height}`);
  if (cs.color !== '') parts.push(`color:${colorToHex(cs.color)}`);
  if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)') parts.push(`background:${colorToHex(cs.backgroundColor)}`);
  if (cs.backgroundImage !== 'none') {
    parts.push(
      /gradient\(/.test(cs.backgroundImage)
        ? `background-image:${hexify(cs.backgroundImage)}`
        : `background-image:${scrubImageUrl(/url\(["']?([^"')]+)/.exec(cs.backgroundImage)?.[1] ?? '')}`,
    );
  }
  if (cs.borderRadius !== '0px') parts.push(`border-radius:${cssRadius(cs.borderRadius)}`);
  if (cs.borderTopWidth !== '0px' && cs.borderTopStyle !== 'none') {
    parts.push(`border:${cs.borderTopWidth} ${cs.borderTopStyle} ${colorToHex(cs.borderTopColor)}`);
  }
  parts.push(`font:${cs.fontWeight} ${cs.fontSize}`);
  if (cs.transform !== 'none') parts.push(`transform:${cs.transform}`);
  if (cs.opacity !== '1') parts.push(`opacity:${cs.opacity}`);
  if (cs.padding !== '0px' && cs.padding !== '') parts.push(`padding:${cs.padding}`);
  return parts.join('; ');
}

interface RuleVisit {
  rule: CSSRule;
  /** @media / @supports / @container conditions wrapping the rule. */
  conditions: string[];
}

function* walkRules(list: CSSRuleList, conditions: string[] = [], depth = 0): Generator<RuleVisit> {
  if (depth > 6) return;
  for (const rule of list) {
    yield { rule, conditions };
    const nested = (rule as CSSGroupingRule).cssRules as CSSRuleList | undefined;
    if (nested !== undefined && rule.type !== 1) {
      const cond =
        (rule as CSSMediaRule).conditionText !== undefined
          ? `@${rule.constructor.name.replace(/^CSS|Rule$/g, '').toLowerCase()} ${(rule as CSSMediaRule).conditionText}`
          : '';
      yield* walkRules(nested, cond !== '' ? [...conditions, cond] : conditions, depth + 1);
    }
  }
}

function safeMatches(el: Element, selector: string): boolean {
  try {
    return el.matches(selector);
  } catch {
    return false;
  }
}

/** Base selector with the state pseudo-classes removed (for matching). */
export function stateBase(selector: string): string | null {
  const stripped = selector
    .replace(STATE_STRIP, '')
    .replace(/::?[a-z-]+(\([^)]*\))?\s*$/i, (m) => (m.startsWith('::') ? '' : m))
    .trim();
  if (stripped === '' || /[>+~]$/.test(stripped)) return null;
  return stripped;
}

function collectSheets(nodes: Element[]): { sheets: CSSStyleSheet[]; roots: number } {
  const sheets = new Set<CSSStyleSheet>();
  const roots = new Set<Document | ShadowRoot>();
  roots.add(document);
  for (const node of nodes) {
    const root = node.getRootNode();
    if (root instanceof ShadowRoot || root instanceof Document) roots.add(root);
  }
  for (const root of roots) {
    for (const sheet of root.styleSheets) sheets.add(sheet);
    for (const sheet of root.adoptedStyleSheets ?? []) sheets.add(sheet);
  }
  return { sheets: [...sheets], roots: roots.size };
}

function rulesOf(sheet: CSSStyleSheet): CSSRuleList | null {
  try {
    return sheet.cssRules;
  } catch {
    return null;
  }
}

export async function collectDesignDetail(
  nodes: HTMLElement[],
  fetchCss: CssFetcher | null,
): Promise<DesignDetail> {
  const layoutSeen = new Map<string, string[]>();
  const transitionSeen = new Map<string, string[]>();
  const layout: string[] = [];
  const typography: string[] = [];
  const pseudo: string[] = [];
  const transitions: string[] = [];
  const animationNames = new Set<string>();
  const usedFamilies = new Set<string>();
  const typeSeen = new Map<string, string[]>();

  for (const el of nodes) {
    const cs = styleOf(el);
    const label = labelOf(el);
    if (layoutSeen.size < MAX_LAYOUT) {
      const line = layoutLine(el, cs);
      if (line !== null) {
        // Identical rules (a row of cards) collapse into one line.
        const key = `${el.tagName}.${[...el.classList].join('.')}|${line}`;
        const list = layoutSeen.get(key) ?? [];
        list.push(label);
        layoutSeen.set(key, list);
      }
    }
    let hasText = false;
    for (const n of el.childNodes) if (n.nodeType === 3 && (n.textContent ?? '').trim() !== '') hasText = true;
    if (hasText) {
      const t = typeLine(cs);
      const list = typeSeen.get(t) ?? [];
      list.push(label);
      typeSeen.set(t, list);
      usedFamilies.add((cs.fontFamily.split(',')[0] ?? '').trim().replace(/^["']|["']$/g, ''));
    }
    if (pseudo.length < MAX_PSEUDO) {
      for (const which of ['::before', '::after'] as const) {
        const fact = pseudoFact(el, which);
        if (fact !== null) pseudo.push(`${label}${which} - ${fact}`);
      }
    }
    if (transitionSeen.size < MAX_TRANSITIONS) {
      const durations = cs.transitionDuration.split(',').map((d) => d.trim());
      if (durations.some((d) => d !== '0s')) {
        const key = cs.transition;
        const list = transitionSeen.get(key) ?? [];
        list.push(label);
        transitionSeen.set(key, list);
      }
    }
    if (cs.animationName !== 'none') {
      for (const name of cs.animationName.split(',')) animationNames.add(name.trim());
    }
  }
  for (const [key, labels] of layoutSeen) {
    const line = key.slice(key.indexOf('|') + 1);
    layout.push(`${labels[0]}${labels.length > 1 ? ` (x${labels.length}, same rules)` : ''} - ${line}`);
  }
  for (const [value, labels] of transitionSeen) {
    transitions.push(`${labels[0]}${labels.length > 1 ? ` (x${labels.length})` : ''} - transition: ${value}`);
  }
  for (const [line, labels] of typeSeen) {
    if (typography.length >= MAX_TYPE) break;
    typography.push(
      `${line} - on ${labels.slice(0, 4).join(', ')}${labels.length > 4 ? ` +${labels.length - 4} more` : ''}`,
    );
  }

  // -- Stylesheet pass: states, variables, keyframes, font faces ---------
  const { sheets } = collectSheets(nodes);
  const readable: CSSRuleList[] = [];
  const blockedUrls: string[] = [];
  for (const sheet of sheets) {
    const rules = rulesOf(sheet);
    if (rules !== null) readable.push(rules);
    else if (sheet.href) blockedUrls.push(sheet.href);
  }
  let fetchedCount = 0;
  let unreadable = 0;
  if (blockedUrls.length > 0 && fetchCss !== null) {
    try {
      const fetched = await fetchCss(blockedUrls.slice(0, 10));
      for (const { text } of fetched) {
        try {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(text);
          readable.push(sheet.cssRules);
          fetchedCount += 1;
        } catch {
          unreadable += 1;
        }
      }
      unreadable += blockedUrls.length - fetched.length;
    } catch {
      unreadable += blockedUrls.length;
    }
  } else {
    unreadable += blockedUrls.length;
  }

  const states: string[] = [];
  const keyframes: string[] = [];
  const fontFaces: string[] = [];
  const rootVars: string[] = [];
  const varNames = new Set<string>();
  const usedVarNames = new Set<string>();
  let matchCalls = 0;
  const anyNodeMatches = (selector: string): boolean => {
    for (const el of nodes) {
      if (matchCalls++ > MAX_MATCH_CALLS) return false;
      if (safeMatches(el, selector)) return true;
    }
    return false;
  };

  for (const list of readable) {
    for (const { rule, conditions } of walkRules(list)) {
      const where = conditions.length > 0 ? ` (inside ${conditions.join(' ')})` : '';
      if (rule.type === 1) {
        const style = rule as CSSStyleRule;
        const text = style.style.cssText;
        const selectorText = style.selectorText;
        if (/^(:root|html)$/i.test(selectorText.trim()) && rootVars.length < MAX_ROOT_VARS) {
          for (let i = 0; i < style.style.length; i++) {
            const prop = style.style.item(i);
            if (prop.startsWith('--') && rootVars.length < MAX_ROOT_VARS) {
              rootVars.push(`${prop}: ${hexify(style.style.getPropertyValue(prop).trim())}${where}`);
            }
          }
        }
        if (text.includes('var(--')) {
          for (const m of text.matchAll(/var\((--[\w-]+)/g)) if (m[1]) varNames.add(m[1]);
          if (matchCalls <= MAX_MATCH_CALLS && anyNodeMatches(selectorText)) {
            for (const m of text.matchAll(/var\((--[\w-]+)/g)) if (m[1]) usedVarNames.add(m[1]);
          }
        }
        if (states.length < MAX_STATES && STATE_PATTERN.test(selectorText)) {
          const parts = selectorText.split(',').map((p) => p.trim()).filter((p) => STATE_PATTERN.test(p));
          const hit = parts.find((p) => {
            const base = stateBase(p);
            return base !== null && anyNodeMatches(base);
          });
          if (hit !== undefined) {
            states.push(`${selectorText.length > 160 ? `${hit} (+ more selectors)` : selectorText} { ${hexify(text).slice(0, 600)} }${where}`);
          }
        }
      } else if (rule.type === 7 && keyframes.length < MAX_KEYFRAMES) {
        const kf = rule as CSSKeyframesRule;
        if (animationNames.has(kf.name)) keyframes.push(hexify(kf.cssText).slice(0, 1500));
      } else if (rule.type === 5) {
        const ff = rule as CSSFontFaceRule;
        const family = ff.style.getPropertyValue('font-family').trim().replace(/^["']|["']$/g, '');
        if (usedFamilies.has(family) && fontFaces.length < 30) {
          const src = ff.style
            .getPropertyValue('src')
            .replace(/url\(["']?([^"')]+)["']?\)/g, (_m, u: string) => `url(${scrubImageUrl(u)})`);
          fontFaces.push(
            `${family} - weight ${ff.style.getPropertyValue('font-weight') || 'normal'}, style ${ff.style.getPropertyValue('font-style') || 'normal'} - src: ${src.slice(0, 400)}`,
          );
        }
      }
    }
  }

  // Resolved values of the variables the region uses, read on the
  // first measured node (custom properties inherit).
  const variables: string[] = [];
  const probe = nodes[0] ?? document.documentElement;
  const probeStyle = styleOf(probe);
  for (const name of usedVarNames) {
    if (variables.length >= MAX_VARS) break;
    const value = probeStyle.getPropertyValue(name).trim();
    variables.push(`${name} = ${value === '' ? '(unset at this element)' : hexify(value)}`);
  }

  // Fonts used without a readable @font-face: say where they come from.
  if (fontFaces.length === 0 && usedFamilies.size > 0) {
    try {
      for (const face of document.fonts) {
        const family = face.family.replace(/^["']|["']$/g, '');
        if (usedFamilies.has(family) && fontFaces.length < 20) {
          fontFaces.push(`${family} - weight ${face.weight}, style ${face.style} - ${face.status} (source rule not readable)`);
        }
      }
    } catch {
      // document.fonts unavailable
    }
  }

  return {
    layout,
    typography,
    states,
    transitions,
    keyframes,
    pseudoElements: pseudo,
    variables,
    rootVariables: rootVars,
    fontFaces,
    stylesheetNote:
      `${readable.length} stylesheet${readable.length === 1 ? '' : 's'} read` +
      (fetchedCount > 0 ? ` (${fetchedCount} cross-origin, fetched by the extension)` : '') +
      (unreadable > 0 ? `; ${unreadable} could not be read` : '') +
      `; ${varNames.size} custom properties referenced across the page.`,
  };
}
