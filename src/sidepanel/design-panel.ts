import { compareTokens, contrast, type TokenSet } from '../design-system/build';
import { copyBar, moreFiles, registerSource, type FeedEntry } from './feed';
import { deliver, siteOf, textDataUrl } from '../shared/output';

/**
 * Side panel: Design System scans. Each card shows the page's colours as
 * real swatches and its type scale, with Copy DESIGN.md, download any
 * file, and a live "Rebuild check": paste or drop a screenshot of your
 * rebuild to compare its colours against the source tokens.
 */

interface DesignRecord {
  id: string;
  base: string;
  at: string;
  tokens: TokenSet;
  files: { name: string; text?: string; dataUrl?: string }[];
}

const INDEX = 'peel:design:index';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

function flash(b: HTMLElement, ok: boolean): void {
  b.classList.add(ok ? 'is-done' : 'is-failed');
  window.setTimeout(() => b.classList.remove('is-done', 'is-failed'), 1200);
}

/** Pixel colours of an image, quantised and counted. */
async function imageColors(file: Blob): Promise<Map<string, number>> {
  const bmp = await createImageBitmap(file);
  const w = Math.min(400, bmp.width);
  const hgt = Math.round((bmp.height / bmp.width) * w);
  const c = new OffscreenCanvas(w, hgt);
  const g = c.getContext('2d') as OffscreenCanvasRenderingContext2D;
  g.drawImage(bmp, 0, 0, w, hgt);
  const data = g.getImageData(0, 0, w, hgt).data;
  const out = new Map<string, number>();
  for (let i = 0; i < data.length; i += 4) {
    const q = (v: number): number => Math.round((v as number) / 8) * 8;
    const k = `${q(data[i] as number)},${q(data[i + 1] as number)},${q(data[i + 2] as number)}`;
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Rebuild check: for each named token colour, is it present in the
 * rebuild screenshot (within ΔRGB 18)? And which big colours in the
 * rebuild are NOT in the token set (drift)?
 */
async function rebuildCheck(t: TokenSet, img: Blob): Promise<{ present: string[]; missing: string[]; drift: string[]; score: number }> {
  const colors = await imageColors(img);
  const total = [...colors.values()].reduce((a, b) => a + b, 0) || 1;
  const pix = [...colors.entries()].map(([k, n]) => ({ rgb: k.split(',').map(Number) as [number, number, number], n }));
  const near = (a: [number, number, number], b: [number, number, number], d = 18): boolean => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < d;
  const present: string[] = [];
  const missing: string[] = [];
  for (const [name, hex] of Object.entries(t.colors)) {
    const rgb = hexToRgb(hex);
    const share = pix.filter((p) => near(p.rgb, rgb)).reduce((a, p) => a + p.n, 0) / total;
    if (share > 0.002) present.push(name);
    else missing.push(name);
  }
  const all = [...Object.values(t.colors), ...t.palette.map((p) => p.hex)].map(hexToRgb);
  const drift = pix
    .filter((p) => p.n / total > 0.03 && !all.some((c) => near(p.rgb, c, 26)))
    .sort((a, b) => b.n - a.n)
    .slice(0, 5)
    .map((p) => `#${p.rgb.map((v) => Math.min(255, v).toString(16).padStart(2, '0')).join('')} (${Math.round((p.n / total) * 100)}%)`);
  const score = Math.round((present.length / Math.max(1, present.length + missing.length)) * 100 - drift.length * 6);
  return { present, missing, drift, score: Math.max(0, Math.min(100, score)) };
}

function tokenCard(title: string, meta: string, body: HTMLElement): HTMLElement {
  const c = el('section', 'tcard');
  const h = el('header', 'tcard-head');
  h.append(el('h3', '', title), el('span', 'tcard-meta', meta));
  c.append(h, body);
  return c;
}

function copyable(node: HTMLElement, text: string): void {
  node.title = `Copy ${text}`;
  node.tabIndex = 0;
  const go = (): void => void navigator.clipboard.writeText(text).then(() => flash(node, true), () => flash(node, false));
  node.addEventListener('click', go);
  node.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      go();
    }
  });
}

/** Inspector-style token cards: colours, type, spacing, shape, depth, components. */
function tokenCards(t: TokenSet, files: DesignRecord['files'] = []): HTMLElement {
  const wrap = el('div', 'tcards');
  const colours = el('div', 'tc-colors');
  const bg = t.colors['background'] ?? '#ffffff';
  const ROLE_ORDER = ['primary', 'on-primary', 'secondary', 'background', 'on-background', 'surface', 'on-surface-variant', 'outline', 'error', 'success', 'warning'];
  const roles = Object.entries(t.colors).sort(([a], [b]) => (ROLE_ORDER.indexOf(a) + 1 || 99) - (ROLE_ORDER.indexOf(b) + 1 || 99));
  for (const [name, hexv] of roles) {
    const tile = el('div', 'tc-color');
    const chip = el('span', 'tc-chip');
    chip.style.background = hexv;
    const darkV = t.colorsDark?.[name];
    if (darkV) {
      chip.style.background = `linear-gradient(90deg, ${hexv} 50%, ${darkV} 50%)`;
      chip.title = `light ${hexv} · dark ${darkV}`;
    }
    const ratio = contrast(hexv, bg);
    const label = el('span', 'tc-color-text');
    label.append(el('b', '', name), el('code', '', hexv));
    tile.append(chip, label);
    if (!name.startsWith('on-') && name !== 'background') tile.append(el('span', `tc-ratio ${ratio >= 4.5 ? 'ok' : ratio >= 3 ? 'mid' : 'low'}`, `${ratio.toFixed(1)}:1`));
    copyable(tile, hexv);
    colours.append(tile);
  }
  for (const p of t.palette.filter((x) => x.share >= 0.5 && x.hex !== '#767676').slice(0, 6)) {
    const tile = el('div', 'tc-color tc-color-extra');
    const chip = el('span', 'tc-chip');
    chip.style.background = p.hex;
    const label = el('span', 'tc-color-text');
    label.append(el('b', '', `also used · ${p.share}%`), el('code', '', p.hex));
    tile.append(chip, label);
    copyable(tile, p.hex);
    colours.append(tile);
  }
  wrap.append(tokenCard('Colours', `${Object.keys(t.colors).length} roles · ${t.mode}${t.colorsDark ? ' + dark' : ''}`, colours));

  const type = el('div', 'tc-type');
  for (const lv of Object.values(t.typography).slice(0, 8)) {
    const row = el('div', 'tc-type-row');
    const sample = el('span', 'tc-type-sample', 'Aa');
    sample.style.fontFamily = `${JSON.stringify(lv.fontFamily)}, system-ui`;
    sample.style.fontWeight = String(lv.fontWeight);
    sample.style.fontSize = `${Math.min(30, Math.max(12, parseFloat(lv.fontSize)))}px`;
    const info = el('span', 'tc-type-info');
    info.append(el('b', '', lv.name), el('code', '', `${lv.fontFamily} · ${lv.fontSize} · ${lv.fontWeight} · ${lv.lineHeight}`));
    row.append(sample, info);
    copyable(row, `font: ${lv.fontWeight} ${lv.fontSize}/${lv.lineHeight} ${JSON.stringify(lv.fontFamily)};`);
    type.append(row);
  }
  wrap.append(tokenCard('Typography', t.fonts.join(', ') || 'system font', type));

  const space = el('div', 'tc-space');
  const vals = Object.entries(t.spacing);
  const max = Math.max(1, ...vals.map(([, v]) => parseFloat(v)));
  for (const [k, v] of vals) {
    const r = el('div', 'tc-space-row');
    const bar = el('span', 'tc-bar');
    bar.style.width = `${Math.max(3, (parseFloat(v) / max) * 100)}%`;
    r.append(el('b', '', k), bar, el('code', '', v));
    copyable(r, v);
    space.append(r);
  }
  wrap.append(tokenCard('Spacing', t.spacingBase > 0 ? `${t.spacingBase}px grid` : 'no strict grid', space));

  const shape = el('div', 'tc-shape');
  for (const [k, v] of Object.entries(t.rounded)) {
    const r = el('div', 'tc-radius');
    const box = el('span', 'tc-radius-box');
    box.style.borderRadius = v;
    r.append(box, el('b', '', k), el('code', '', v));
    copyable(r, v);
    shape.append(r);
  }
  for (const [k, v] of Object.entries(t.shadows)) {
    const r = el('div', 'tc-radius');
    const box = el('span', 'tc-shadow-box');
    box.style.boxShadow = v;
    r.append(box, el('b', '', k));
    copyable(r, v);
    shape.append(r);
  }
  if (shape.childElementCount > 0) wrap.append(tokenCard('Shape and depth', `${Object.keys(t.rounded).length} radii · ${Object.keys(t.shadows).length} shadows`, shape));

  // Components rendered from the tokens themselves: what the system looks like.
  const comps = el('div', 'tc-comps');
  const resolve = (v: string | undefined): string => {
    if (!v) return '';
    const m = /^\{(\w+)\.([\w-]+)\}$/.exec(v);
    if (!m) return v;
    const group = (t as unknown as Record<string, Record<string, unknown>>)[m[1] === 'colors' ? 'colors' : m[1] === 'rounded' ? 'rounded' : 'spacing'];
    const val = group?.[m[2] ?? ''];
    return typeof val === 'string' ? val : '';
  };
  const baseNames = Object.keys(t.components).filter((n) => !/-(hover|focus|active|disabled)$/.test(n));
  for (const name of baseNames.slice(0, 6)) {
    const c = t.components[name] as Record<string, string>;
    const shot = files.find((f) => f.name === `components/${name}.png`)?.dataUrl;
    const states = ['hover', 'focus', 'active', 'disabled'].filter((st) => t.components[`${name}-${st}`]);
    if (shot) {
      const fig = el('figure', 'tc-shot');
      const img = el('img');
      img.src = shot;
      img.alt = `${name} as it looks on the page`;
      fig.append(img, el('figcaption', '', `${name}${states.length ? ` · states: ${states.join(', ')}` : ''}`));
      comps.append(fig);
      continue;
    }
    const demo = el(name === 'input' ? 'span' : 'span', `tc-demo tc-demo-${name}`, name === 'input' ? 'Search…' : name === 'link' ? 'Read more' : name.includes('button') ? 'Button' : name);
    demo.style.background = resolve(c['backgroundColor']) || 'transparent';
    demo.style.color = resolve(c['textColor']) || 'inherit';
    demo.style.borderRadius = resolve(c['rounded']) || '0';
    if (c['padding']) demo.style.padding = c['padding'];
    if (c['border']) demo.style.border = c['border'];
    const row = el('div', 'tc-comp');
    row.append(demo, el('code', '', `${name}${states.length ? ` · ${states.join(', ')}` : ''}`));
    comps.append(row);
  }
  if (comps.childElementCount > 0) wrap.append(tokenCard('Components', `${baseNames.length} found`, comps));
  return wrap;
}

let allRecords: DesignRecord[] = [];

/** Scored rebuild: pick the design scan of your rebuild, get a score per part. */
function scoreRebuild(r: DesignRecord): HTMLElement {
  const box = el('section', 'tcard score');
  const head = el('header', 'tcard-head');
  head.append(el('h3', '', 'Score a rebuild'), el('span', 'tcard-meta', 'colours · type · spacing · shape · components'));
  box.append(head);
  const others = allRecords.filter((x) => x.id !== r.id);
  const body = el('div', 'score-body');
  if (others.length === 0) {
    body.append(el('p', 'fine-print', 'Open your rebuild (localhost works), press Design there, then come back: pick it here to get a score.'));
    box.append(body);
    return box;
  }
  const pick = el('select', 'score-pick');
  pick.append(el('option', '', 'Choose the scan of your rebuild…'));
  for (const o of others) {
    const opt = el('option', '', `${o.tokens.name} · ${siteOf(o.tokens.url)}`);
    opt.value = o.id;
    pick.append(opt);
  }
  const out = el('div', 'score-out');
  pick.addEventListener('change', () => {
    const o = others.find((x) => x.id === pick.value);
    if (!o) return;
    const res = compareTokens(r.tokens, o.tokens);
    const big = el('div', `score-big ${res.score >= 85 ? 'tone-ok' : res.score >= 60 ? 'tone-warn' : 'tone-bad'}`);
    big.append(el('b', '', `${res.score}`), el('span', '', 'out of 100'));
    const list = el('div', 'score-parts');
    for (const p of res.parts) {
      const row = el('div', 'score-part');
      const bar = el('span', 'score-bar');
      const fill = el('i');
      fill.style.width = `${p.score}%`;
      fill.className = p.score >= 85 ? 'tone-ok' : p.score >= 60 ? 'tone-warn' : 'tone-bad';
      bar.append(fill);
      row.append(el('b', '', p.name), bar, el('span', 'score-n', String(p.score)), el('p', 'score-note', p.note));
      list.append(row);
    }
    out.replaceChildren(big, list);
  });
  body.append(pick, out);
  box.append(body);
  return box;
}

function designDetail(r: DesignRecord): HTMLElement {
  const t = r.tokens;
  const body = el('div', 'detail detail-design');
  const designMd = r.files.find((f) => f.name === 'DESIGN.md')?.text ?? '';
  const skillMd = r.files.find((f) => f.name === 'SKILL.md')?.text ?? '';
  const acts = copyBar({
    short: async () => designMd,
    full: skillMd ? async () => `${designMd}\n\n---\n\n${skillMd}` : null,
    fileName: (len) => `${r.base}-${len === 'short' ? 'DESIGN' : 'DESIGN-and-SKILL'}.md`,
    site: siteOf(t.url),
    defaultLength: 'short',
    hint: { short: 'DESIGN.md', full: 'DESIGN.md + SKILL.md' },
  });
  const files = el('div', 'xsheet');
  for (const f of r.files) {
    const b = el('button', 'xbtn');
    b.type = 'button';
    b.append(el('b', '', f.name), el('span', '', f.dataUrl ? 'image' : `${Math.max(1, Math.round((f.text?.length ?? 0) / 1024))} KB`));
    b.addEventListener('click', () => {
      const url = f.dataUrl ?? textDataUrl(f.text ?? '', f.name.endsWith('.json') ? 'application/json' : f.name.endsWith('.css') ? 'text/css' : f.name.endsWith('.js') ? 'text/javascript' : 'text/markdown');
      void deliver(url, `${r.base}-${f.name}`, { explicit: true, site: siteOf(t.url) }).then(() => flash(b, true), () => flash(b, false));
    });
    files.append(b);
  }
  const verify = el('div', 'verify');
  verify.tabIndex = 0;
  verify.innerHTML = '<b>Quick colour check</b><span>Paste or drop a screenshot of your rebuild to compare its colours.</span>';
  const result = el('div', 'verify-result');
  const run = (blob: Blob): void => {
    verify.classList.add('is-busy');
    void rebuildCheck(t, blob).then((res) => {
      verify.classList.remove('is-busy');
      result.replaceChildren(
        el('div', `verify-score ${res.score >= 80 ? 'tone-ok' : res.score >= 50 ? 'tone-warn' : 'tone-bad'}`, `${res.score}% match`),
        el('p', '', res.missing.length ? `Missing token colours: ${res.missing.join(', ')}.` : 'Every token colour appears in the rebuild.'),
        el('p', '', res.drift.length ? `Colours not in the system: ${res.drift.join(', ')}.` : 'No off-system colours found.'),
      );
    });
  };
  verify.addEventListener('paste', (e) => {
    const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
    if (f) run(f);
  });
  verify.addEventListener('dragover', (e) => {
    e.preventDefault();
    verify.classList.add('is-over');
  });
  verify.addEventListener('dragleave', () => verify.classList.remove('is-over'));
  verify.addEventListener('drop', (e) => {
    e.preventDefault();
    verify.classList.remove('is-over');
    const f = [...(e.dataTransfer?.files ?? [])].find((x) => x.type.startsWith('image/'));
    if (f) run(f);
  });
  const pages = t.pages?.length ?? 1;
  const merged = el('p', 'fine-print', pages > 1 ? `Measured across ${pages} pages of ${siteOf(t.url)}. Scan another page to add it.` : `Measured on one page. Scan another page of ${siteOf(t.url)} and it merges into this system.`);
  body.append(acts, merged, tokenCards(t, r.files), scoreRebuild(r), verify, result, moreFiles(files, `All ${r.files.length} files`));
  return body;
}

async function removeDesign(id: string): Promise<void> {
  const got = await chrome.storage.session.get(INDEX);
  const ids = ((got[INDEX] as string[] | undefined) ?? []).filter((x) => x !== id);
  await chrome.storage.session.set({ [INDEX]: ids });
  await chrome.storage.session.remove(`peel:design:${id}`);
}

async function designEntries(): Promise<FeedEntry[]> {
  const got = await chrome.storage.session.get(INDEX);
  const ids = (got[INDEX] as string[] | undefined) ?? [];
  const recs = ids.length ? await chrome.storage.session.get(ids.map((id) => `peel:design:${id}`)) : {};
  const items = ids.map((id) => recs[`peel:design:${id}`] as DesignRecord | undefined).filter((x): x is DesignRecord => x !== undefined);
  allRecords = items;
  return items.map((r) => {
    const t = r.tokens;
    const designMd = r.files.find((f) => f.name === 'DESIGN.md')?.text ?? null;
    return {
      key: `design:${r.id}`,
      kind: 'design' as const,
      site: siteOf(t.url),
      title: t.name,
      line: `Design system · ${Object.keys(t.colors).length} colours · ${t.fonts[0] ?? 'system font'}${(t.pages?.length ?? 1) > 1 ? ` · ${t.pages.length} pages` : ''}${t.colorsDark ? ' · dark' : ''}`,
      at: Date.parse(r.at) || Date.now(),
      state: 'ready' as const,
      thumb: { swatches: [t.colors['primary'], t.colors['background'], t.colors['on-background'], t.colors['secondary'] ?? t.colors['outline']].filter((x): x is string => typeof x === 'string') },
      sig: `${r.id}|${allRecords.length}`,
      copy: designMd ? async () => designMd : null,
      copyLabel: 'Copy DESIGN.md',
      detail: () => designDetail(r),
      remove: () => removeDesign(r.id),
    };
  });
}

export function registerDesignSource(): void {
  registerSource({
    kind: 'design',
    load: designEntries,
    watch: (onChange) => {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'session' && Object.keys(changes).some((k) => k.startsWith('peel:design:'))) onChange();
      });
    },
  });
}
