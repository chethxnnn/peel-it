import { buildTokens, mergeSamples, toCssVars, toDesignMd, toSkillMd, toTailwindPreset, toTokensJson, type StyleSample, type TokenSet } from './build';
import { scanDesignSystem } from './scan';

/**
 * Design System mode, content side: a small glass toast, the scan, the
 * files, and a hand-off to the worker, which zips and delivers them.
 */

export interface DesignFiles {
  tokens: TokenSet;
  files: { name: string; text?: string; dataUrl?: string }[];
}

function toast(): { set(text: string, done?: boolean): void; close(): void; hide(v: boolean): void } {
  const host = document.createElement('div');
  host.id = 'peel-it-design-toast';
  host.setAttribute('data-peel-root', 'design');
  host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;left:50%;bottom:28px;transform:translateX(-50%);';
  const root = host.attachShadow({ mode: 'closed' });
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  root.innerHTML = `<style>
    .t{font:500 13px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;
      display:flex;align-items:center;gap:10px;padding:11px 16px 11px 12px;border-radius:999px;
      background:${dark ? 'rgba(28,28,31,.86)' : 'rgba(255,255,255,.86)'};color:${dark ? '#f5f5f7' : '#1d1d1f'};
      backdrop-filter:blur(24px) saturate(180%);-webkit-backdrop-filter:blur(24px) saturate(180%);
      box-shadow:0 18px 50px rgba(0,0,0,.22),0 0 0 .5px rgba(0,0,0,.12);
      animation:in .5s cubic-bezier(.34,1.3,.64,1) both}
    .d{width:18px;height:18px;border-radius:50%;background:conic-gradient(from 0deg,#e8a800,#ff6b3d,#7d3cf0,#0071e3,#1f8a3d,#e8a800);
      animation:spin 1.1s linear infinite;-webkit-mask:radial-gradient(circle,transparent 5px,#000 5.5px);mask:radial-gradient(circle,transparent 5px,#000 5.5px)}
    .ok .d{animation:none;background:#1f8a3d;-webkit-mask:none;mask:none}
    .out{animation:out .25s ease forwards}
    @keyframes in{from{opacity:0;transform:translateY(14px) scale(.96)}}
    @keyframes out{to{opacity:0;transform:translateY(8px) scale(.98)}}
    @keyframes spin{to{transform:rotate(1turn)}}
    @media (prefers-reduced-motion:reduce){.t,.d{animation:none}}
  </style><div class="t" role="status"><span class="d"></span><span class="x"></span></div>`;
  document.documentElement.append(host);
  const t = root.querySelector('.t') as HTMLElement;
  const x = root.querySelector('.x') as HTMLElement;
  return {
    set(text, done = false) {
      x.textContent = text;
      t.classList.toggle('ok', done);
    },
    close() {
      t.classList.add('out');
      window.setTimeout(() => host.remove(), 260);
    },
    hide(v: boolean) {
      host.style.visibility = v ? 'hidden' : '';
    },
  };
}

/** A swatch sheet: one row of named colours, one of the wider palette. */
async function palettePng(t: TokenSet): Promise<string | null> {
  try {
    const named = Object.entries(t.colors);
    const W = 1200;
    const H = 520;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    if (!g) return null;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#1d1d1f';
    g.font = '600 28px system-ui, sans-serif';
    g.fillText(t.name, 40, 56);
    g.font = '400 15px system-ui, sans-serif';
    g.fillStyle = '#6e6e73';
    g.fillText(`Design tokens extracted by Peel It · ${t.fonts.join(', ')}`, 40, 84);
    const cols = Math.max(1, named.length);
    const sw = Math.min(150, (W - 80 - (cols - 1) * 12) / cols);
    named.forEach(([name, hexv], i) => {
      const x = 40 + i * (sw + 12);
      g.fillStyle = hexv;
      g.beginPath();
      g.roundRect(x, 120, sw, 150, 14);
      g.fill();
      g.strokeStyle = 'rgba(0,0,0,.08)';
      g.stroke();
      g.fillStyle = '#1d1d1f';
      g.font = '600 13px system-ui, sans-serif';
      g.fillText(name, x, 294);
      g.fillStyle = '#6e6e73';
      g.font = '400 12px ui-monospace, monospace';
      g.fillText(hexv, x, 312);
    });
    const pal = t.palette.slice(0, 12);
    const pw = (W - 80 - (pal.length - 1) * 8) / Math.max(1, pal.length);
    pal.forEach((p, i) => {
      const x = 40 + i * (pw + 8);
      g.fillStyle = p.hex;
      g.beginPath();
      g.roundRect(x, 350, pw, 90, 10);
      g.fill();
      g.strokeStyle = 'rgba(0,0,0,.08)';
      g.stroke();
      g.fillStyle = '#6e6e73';
      g.font = '400 11px ui-monospace, monospace';
      g.fillText(p.hex, x, 460);
    });
    return c.toDataURL('image/png');
  } catch {
    return null;
  }
}

export async function runDesignScan(): Promise<{ ok: boolean; error?: string }> {
  const t = toast();
  t.set('Reading the design system…');
  try {
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const here = scanDesignSystem();
    // Earlier scans of this site in this session merge in: one system, many pages.
    const prior = (await chrome.runtime.sendMessage({ type: 'peel:design-prior', host: location.hostname }).catch(() => null)) as { samples?: StyleSample[] } | null;
    const others = (prior?.samples ?? []).filter((x) => !(x.pages ?? [x.page.url]).includes(location.href));
    const sample = others.length > 0 ? mergeSamples([here, ...others]) : here;
    const pages = sample.pages?.length ?? 1;
    t.set(`Measured ${here.page.elements.toLocaleString()} elements${pages > 1 ? ` (merged with ${pages - 1} more page${pages === 2 ? '' : 's'})` : ''}. Writing DESIGN.md…`);
    const tokens = buildTokens(sample);
    const png = await palettePng(tokens);
    // Component screenshots: the examples on this page that are fully on screen.
    const shots = here.components
      .filter((c) => c.rect && c.rect.w > 4 && c.rect.h > 4 && c.rect.x >= 0 && c.rect.y >= 0 && c.rect.x + c.rect.w <= innerWidth && c.rect.y + c.rect.h <= innerHeight)
      .map((c) => ({ name: c.kind === 'button' ? 'button-primary' : c.kind, rect: c.rect as NonNullable<typeof c.rect> }));
    let shotFiles: { name: string; dataUrl: string }[] = [];
    if (shots.length > 0) {
      t.hide(true);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))));
      const got = (await chrome.runtime.sendMessage({ type: 'peel:design-shots', shots, dpr: devicePixelRatio }).catch(() => null)) as { files?: { name: string; dataUrl: string }[] } | null;
      t.hide(false);
      shotFiles = got?.files ?? [];
    }
    const files: DesignFiles['files'] = [
      { name: 'DESIGN.md', text: toDesignMd(tokens) },
      { name: 'SKILL.md', text: toSkillMd(tokens) },
      { name: 'tokens.json', text: toTokensJson(tokens) },
      { name: 'tokens.css', text: toCssVars(tokens) },
      { name: 'tailwind.preset.js', text: toTailwindPreset(tokens) },
    ];
    if (png) files.push({ name: 'palette.png', dataUrl: png });
    for (const f of shotFiles) files.push({ name: `components/${f.name}.png`, dataUrl: f.dataUrl });
    const res = (await chrome.runtime.sendMessage({ type: 'peel:design-save', tokens, files, sample })) as { ok?: boolean; error?: string } | undefined;
    if (!res?.ok) throw new Error(res?.error ?? 'The extension did not answer.');
    t.set(`DESIGN.md ready · ${Object.keys(tokens.colors).length} colours, ${Object.keys(tokens.typography).length} type levels`, true);
    window.setTimeout(() => t.close(), 2600);
    return { ok: true };
  } catch (err) {
    t.set(err instanceof Error ? err.message : 'Design scan failed.');
    window.setTimeout(() => t.close(), 4000);
    return { ok: false, error: String(err) };
  }
}
