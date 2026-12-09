import { deepElements } from '../capture/deep-dom';
import { isPeelUi } from '../shared/own-ui';
import type { ComponentSample, StateName, StyleSample } from './build';

/**
 * Design System mode, page side: walk the composed DOM (shadow roots and
 * same-origin frames included) and weigh every visible element's styles
 * by how much of the page they actually paint. The pure builder turns
 * this into tokens.
 */

const MAX_ELEMENTS = 6000;

function bump(rec: Record<string, number>, key: string, w: number): void {
  if (!key) return;
  rec[key] = (rec[key] ?? 0) + w;
}

function ownText(el: Element): number {
  let n = 0;
  for (const c of el.childNodes) if (c.nodeType === 3) n += (c.textContent ?? '').trim().length;
  return n;
}

function rootVars(): Record<string, string> {
  const out: Record<string, string> = {};
  const cs = getComputedStyle(document.documentElement);
  const visit = (rules: CSSRuleList): void => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule && /(^|,)\s*(:root|html)\s*(,|$)/.test(rule.selectorText)) {
        for (const name of rule.style) {
          if (name.startsWith('--') && Object.keys(out).length < 400) out[name] = cs.getPropertyValue(name).trim() || rule.style.getPropertyValue(name).trim();
        }
      } else if ('cssRules' in rule) {
        try {
          visit((rule as CSSGroupingRule).cssRules);
        } catch {
          // ignore
        }
      }
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      visit(sheet.cssRules);
    } catch {
      // Cross-origin sheet: its rules are not readable.
    }
  }
  return out;
}

// -- dark mode and states from the CSSOM (v1.1) ------------------------------

function eachRule(visit: (rule: CSSStyleRule, media: string) => void): void {
  const walk = (rules: CSSRuleList, media: string): void => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) visit(rule, media);
      else if (rule instanceof CSSMediaRule) {
        try {
          walk(rule.cssRules, `${media} ${rule.conditionText}`);
        } catch {
          // ignore
        }
      } else if ('cssRules' in rule) {
        try {
          walk((rule as CSSGroupingRule).cssRules, media);
        } catch {
          // ignore
        }
      }
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules, '');
    } catch {
      // Cross-origin sheet: unreadable.
    }
  }
}

const DARK_SEL = /(^|[\s,])(:root|html|body)?(\.dark|\[data-theme=["']?dark["']?\]|\[data-mode=["']?dark["']?\]|\[data-color-scheme=["']?dark["']?\]|\.theme-dark)/;

/** Values the page declares for a dark theme: by media query or by a dark class / attribute on the root. */
function darkValues(): Record<string, string> {
  const out: Record<string, string> = {};
  eachRule((rule, media) => {
    const byMedia = /prefers-color-scheme:\s*dark/.test(media) && /(^|,)\s*(:root|html|body)\b/.test(rule.selectorText);
    const byClass = DARK_SEL.test(rule.selectorText) && /(:root|html|body|^\s*\.dark|^\s*\[data-)/.test(rule.selectorText);
    if (!byMedia && !byClass) return;
    for (const name of rule.style) {
      if (Object.keys(out).length > 400) return;
      const v = rule.style.getPropertyValue(name).trim();
      if (name.startsWith('--')) out[name] = v;
      else if (/\bbody\b/.test(rule.selectorText) && (name === 'background-color' || name === 'background' || name === 'color')) out[`body:${name === 'background' ? 'background-color' : name}`] = v;
    }
  });
  return out;
}

const STATE_RE = /:(hover|focus-visible|focus|active|disabled)\b/;
const STATE_PROPS = ['background-color', 'color', 'border-color', 'box-shadow', 'outline', 'opacity', 'transform', 'text-decoration'];
interface StateRule {
  base: string;
  state: StateName;
  decl: Record<string, string>;
}
let stateRules: StateRule[] | null = null;

function collectStateRules(): StateRule[] {
  if (stateRules) return stateRules;
  const out: StateRule[] = [];
  eachRule((rule) => {
    if (!STATE_RE.test(rule.selectorText) || out.length > 1500) return;
    const decl: Record<string, string> = {};
    for (const p of STATE_PROPS) {
      const v = rule.style.getPropertyValue(p).trim() || (p === 'background-color' ? rule.style.getPropertyValue('background').trim() : '');
      if (v) decl[p] = v;
    }
    if (Object.keys(decl).length === 0) return;
    for (const sel of rule.selectorText.split(',')) {
      const m = STATE_RE.exec(sel);
      if (!m) continue;
      const state = (m[1] === 'focus-visible' ? 'focus' : m[1]) as StateName;
      const base = sel.replace(/:(hover|focus-visible|focus|active|disabled)\b/g, '').replace(/:not\(\s*\)/g, '').trim() || '*';
      out.push({ base, state, decl });
    }
  });
  stateRules = out;
  return out;
}

/** Resolve var() against the element so the state values are real colours. */
function resolveValue(el: Element, v: string): string {
  if (!v.includes('var(')) return v;
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
  probe.style.color = v;
  el.parentElement?.append(probe);
  const out = probe.isConnected ? getComputedStyle(probe).color : v;
  probe.remove();
  return out;
}

function statesOf(el: Element): ComponentSample['states'] {
  const out: NonNullable<ComponentSample['states']> = {};
  for (const r of collectStateRules()) {
    let hit = false;
    try {
      hit = el.matches(r.base);
    } catch {
      hit = false;
    }
    if (!hit) continue;
    const cur = (out[r.state] ??= {});
    for (const [k, v] of Object.entries(r.decl)) cur[k] = /color/.test(k) ? resolveValue(el, v) : v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function frameworks(): string[] {
  const w = window as unknown as Record<string, unknown>;
  const f: string[] = [];
  if (document.querySelector('[data-reactroot], #__next') || w['__NEXT_DATA__']) f.push(w['__NEXT_DATA__'] || document.querySelector('#__next') ? 'Next.js' : 'React');
  if (document.querySelector('[data-v-app], [data-server-rendered]') || w['__NUXT__']) f.push(w['__NUXT__'] ? 'Nuxt' : 'Vue');
  if (document.querySelector('[ng-version]')) f.push('Angular');
  if (document.querySelector('[class*="svelte-"]')) f.push('Svelte');
  const cls = document.body?.innerHTML.slice(0, 200_000) ?? '';
  if (/\b(?:px|py|mt|mb|gap|rounded|text)-(?:\d|\[)/.test(cls) && /\b(?:flex|grid)\b/.test(cls)) f.push('Tailwind CSS');
  if (document.querySelector('[class*="MuiButton"]')) f.push('Material UI');
  if (document.querySelector('[class*="chakra-"]')) f.push('Chakra UI');
  if (document.querySelector('[data-radix-collection-item], [data-radix-popper-content-wrapper]')) f.push('Radix');
  return f;
}

// -- browser defaults --------------------------------------------------------
// Form controls the page never styled still report a font (Arial 13.33px) and a
// padding (1px 2px). Those are the browser's, not the site's, so we read the
// real defaults from a blank same-origin frame and skip values that match.

interface UaDefault {
  font: string;
  padding: string;
}
const FORM_TAGS = ['input', 'button', 'select', 'textarea'];
let uaCache: Record<string, UaDefault> | null = null;

function padOf(cs: CSSStyleDeclaration): string {
  const pad = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft];
  return pad[0] === pad[2] && pad[1] === pad[3] ? (pad[0] === pad[1] ? pad[0]! : `${pad[0]} ${pad[1]}`) : pad.join(' ');
}

function uaDefaults(): Record<string, UaDefault> {
  if (uaCache) return uaCache;
  const out: Record<string, UaDefault> = {};
  const frame = document.createElement('iframe');
  frame.id = 'peel-it-ua-probe';
  frame.style.cssText = 'position:fixed;left:-9999px;top:0;width:10px;height:10px;visibility:hidden;border:0';
  try {
    document.documentElement.appendChild(frame);
    const doc = frame.contentDocument;
    if (doc) {
      doc.body.innerHTML = '<input><button>x</button><select><option>x</option></select><textarea></textarea>';
      for (const tag of FORM_TAGS) {
        const el = doc.querySelector(tag);
        if (!el) continue;
        const cs = frame.contentWindow!.getComputedStyle(el);
        out[tag] = { font: `${cs.fontFamily}|${Math.round(parseFloat(cs.fontSize) * 10) / 10}px`, padding: padOf(cs) };
      }
    }
  } catch {
    // sandboxed page: fall back to the pure filter in build.ts
  } finally {
    frame.remove();
  }
  uaCache = out;
  return out;
}

function isUaFont(el: Element, cs: CSSStyleDeclaration): boolean {
  const d = uaDefaults()[el.tagName.toLowerCase()];
  return d !== undefined && d.font === `${cs.fontFamily}|${Math.round(parseFloat(cs.fontSize) * 10) / 10}px`;
}

function isUaPadding(el: Element, cs: CSSStyleDeclaration): boolean {
  const d = uaDefaults()[el.tagName.toLowerCase()];
  return d !== undefined && d.padding === padOf(cs);
}

function component(kind: ComponentSample['kind'], el: Element): ComponentSample {
  const cs = getComputedStyle(el);
  const box = el.getBoundingClientRect();
  const states = statesOf(el);
  const padding = isUaPadding(el, cs) ? '' : padOf(cs);
  return {
    kind,
    bg: cs.backgroundColor,
    text: cs.color,
    border: parseFloat(cs.borderTopWidth) > 0 ? `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}` : 'none',
    radius: cs.borderTopLeftRadius,
    padding,
    height: `${Math.round(el.getBoundingClientRect().height)}px`,
    font: `${Math.round(parseFloat(cs.fontSize) * 10) / 10}px|${cs.fontWeight}`,
    shadow: cs.boxShadow,
    ...(states ? { states } : {}),
    rect: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) },
  };
}

function isFilled(el: Element): boolean {
  const c = getComputedStyle(el).backgroundColor;
  return c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent';
}

function visible(el: Element): DOMRect | null {
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return null;
  const cs = getComputedStyle(el);
  if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return null;
  return r;
}

export function scanDesignSystem(): StyleSample {
  stateRules = null;
  const s: StyleSample = {
    text: {},
    bg: {},
    border: {},
    type: {},
    radius: {},
    shadow: {},
    space: {},
    motion: {},
    vars: rootVars(),
    dark: darkValues(),
    pages: [location.href],
    components: [],
    page: { url: location.href, title: document.title, width: innerWidth, height: document.documentElement.scrollHeight, elements: 0, framework: frameworks() },
  };
  // The canvas the page paints on first.
  const htmlBg = getComputedStyle(document.documentElement).backgroundColor;
  const bodyBg = document.body ? getComputedStyle(document.body).backgroundColor : '';
  const canvas = bodyBg && bodyBg !== 'rgba(0, 0, 0, 0)' ? bodyBg : htmlBg && htmlBg !== 'rgba(0, 0, 0, 0)' ? htmlBg : 'rgb(255, 255, 255)';
  bump(s.bg, canvas, innerWidth * Math.max(innerHeight, 800));

  let n = 0;
  const comps: Partial<Record<ComponentSample['kind'], boolean>> = {};
  for (const { el } of deepElements(document)) {
    if (n >= MAX_ELEMENTS) break;
    if (el instanceof HTMLScriptElement || el instanceof HTMLStyleElement || el.tagName === 'svg' || el.closest('svg')) continue;
    if (el.closest('[data-peel-root]') || isPeelUi(el)) continue;
    const r = visible(el);
    if (!r) continue;
    n += 1;
    const cs = getComputedStyle(el);
    const area = Math.min(r.width * r.height, innerWidth * 3000);
    if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)') bump(s.bg, cs.backgroundColor, area);
    const text = ownText(el);
    if (text > 0) {
      bump(s.text, cs.color, text);
    }
    if (text > 0 && !isUaFont(el, cs)) {
      const key = [cs.fontFamily, `${Math.round(parseFloat(cs.fontSize) * 10) / 10}px`, cs.fontWeight, cs.lineHeight, cs.letterSpacing, el.tagName.toLowerCase()].join('|');
      bump(s.type, key, text);
    }
    for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
      if (parseFloat(cs.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 && cs.getPropertyValue(`border-${side.toLowerCase()}-style`) !== 'none') {
        bump(s.border, cs.getPropertyValue(`border-${side.toLowerCase()}-color`), 1);
        break;
      }
    }
    const rad = cs.borderTopLeftRadius;
    if (rad && rad !== '0px' && !rad.includes('%')) bump(s.radius, rad, 1);
    else if (rad.includes('%') && parseFloat(rad) >= 50) bump(s.radius, '9999px', 1);
    if (cs.boxShadow && cs.boxShadow !== 'none') bump(s.shadow, cs.boxShadow, 1);
    const pads = isUaPadding(el, cs) ? [] : [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft];
    for (const p of [...pads, cs.marginTop, cs.marginBottom, cs.rowGap, cs.columnGap]) {
      const v = parseFloat(p);
      if (v > 0 && Number.isFinite(v)) bump(s.space, `${Math.round(v)}px`, 1);
    }
    if (cs.transitionDuration && cs.transitionDuration !== '0s') {
      const d = cs.transitionDuration.split(',')[0]!.trim();
      const ms = d.endsWith('ms') ? parseFloat(d) : parseFloat(d) * 1000;
      if (ms > 0) bump(s.motion, `${Math.round(ms)}ms|${cs.transitionTimingFunction.split(/,(?![^(]*\))/)[0]!.trim()}`, 1);
    }
    // Component samples: the first good example of each kind.
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    if ((tag === 'button' || role === 'button' || (tag === 'a' && /btn|button|cta/i.test(el.className.toString()))) && r.height >= 24 && r.height <= 72) {
      if (isFilled(el) && !comps.button) {
        comps.button = true;
        s.components.push(component('button', el));
      } else if (!isFilled(el) && !comps['button-secondary'] && parseFloat(cs.borderTopWidth) > 0) {
        comps['button-secondary'] = true;
        s.components.push(component('button-secondary', el));
      }
    }
    if ((tag === 'input' && /^(text|email|search|password|url|tel|)$/.test((el as HTMLInputElement).type)) || tag === 'textarea') {
      if (!comps.input) {
        comps.input = true;
        s.components.push(component('input', el));
      }
    }
    if (tag === 'a' && text > 0 && !comps.link && !isFilled(el)) {
      comps.link = true;
      s.components.push(component('link', el));
    }
    if (!comps.card && (tag === 'article' || /card/i.test(el.className.toString())) && r.width > 160 && r.height > 100 && (cs.boxShadow !== 'none' || parseFloat(cs.borderTopWidth) > 0)) {
      comps.card = true;
      s.components.push(component('card', el));
    }
    if (!comps.nav && (tag === 'nav' || tag === 'header') && r.width > innerWidth * 0.6) {
      comps.nav = true;
      s.components.push(component('nav', el));
    }
    if (!comps.chip && /chip|badge|tag|pill/i.test(el.className.toString()) && r.height <= 32 && text > 0) {
      comps.chip = true;
      s.components.push(component('chip', el));
    }
  }
  s.page.elements = n;
  return s;
}
