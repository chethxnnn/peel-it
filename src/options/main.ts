import '@fontsource-variable/inter/wght.css';
import '../design/tokens.css';
import '../ui/kit.css';
import './options.css';
import { chips, h, row, segmented, select, spring, switchEl, toast } from '../ui/controls';
import { MODES, MODE_ORDER } from '../ui/modes';
import { AGENT_LABEL, pickAndInstall } from '../shared/agents';
import { buildFileName } from '../shared/output';
import {
  ACCENTS,
  DEFAULTS,
  SETTINGS_KEY,
  bindAppearance,
  loadSettings,
  modesForRoles,
  normalizeSettings,
  presetsForRoles,
  saveSettings,
  type Accent,
  type Agent,
  type ExtraFile,
  type ModeId,
  type Role,
  type Settings,
  type Theme,
} from '../shared/settings';

/**
 * Settings page (v1.0). Every control saves on change; the side panel,
 * content scripts and worker follow through chrome.storage.onChanged,
 * so there is no Save button.
 */

const nav = document.querySelector('.nav') as HTMLElement;
const content = document.querySelector('.content') as HTMLElement;
(document.querySelector('.logo') as HTMLImageElement).src = chrome.runtime.getURL('public/icons/icon-48.png');
(document.querySelector('.ver') as HTMLElement).textContent = `Version ${chrome.runtime.getManifest().version}`;

let s: Settings = DEFAULTS;

async function set<K extends keyof Settings>(key: K, value: Settings[K]): Promise<void> {
  s = await saveSettings({ [key]: value } as Partial<Settings>);
}

const ROLES: { value: Role; label: string; title: string }[] = [
  { value: 'builder', label: 'Builder', title: 'Rebuild and ship UI' },
  { value: 'learner', label: 'Learner', title: 'Understand how sites work' },
  { value: 'designer', label: 'Designer', title: 'Tokens and design systems' },
  { value: 'reverse', label: 'API explorer', title: 'Map and reuse APIs' },
  { value: 'qa', label: 'QA / debugging', title: 'Bug reports for agents' },
];

const EXTRAS: { value: ExtraFile; label: string; title: string }[] = [
  { value: 'har', label: 'HAR', title: 'Open in DevTools or any HAR viewer' },
  { value: 'openapi', label: 'OpenAPI', title: 'OpenAPI 3.1 spec of the endpoints seen' },
  { value: 'types', label: 'TypeScript types', title: 'Response types, with Zod schemas' },
  { value: 'postman', label: 'Postman', title: 'Postman collection' },
  { value: 'repro', label: 'Playwright repro', title: 'A test that replays your steps' },
  { value: 'raw', label: 'Raw zip', title: 'Everything in one zip' },
  { value: 'evidence', label: 'Evidence JSON', title: 'The component file evidence as JSON' },
  { value: 'screenshot', label: 'Screenshot', title: 'PNG of the peeled region' },
];

const THEMES: { value: Theme; label: string; bg: string; fg: string; card: string }[] = [
  { value: 'system', label: 'System', bg: 'linear-gradient(135deg,#f4f4f6 50%,#0e0e10 50%)', fg: '#1d1d1f', card: 'linear-gradient(135deg,#fff 50%,#1b1b1e 50%)' },
  { value: 'light', label: 'Light', bg: '#f4f4f6', fg: '#1d1d1f', card: '#ffffff' },
  { value: 'dark', label: 'Dark', bg: '#0e0e10', fg: '#f5f5f7', card: '#1b1b1e' },
  { value: 'midnight', label: 'Midnight', bg: '#000000', fg: '#f5f5f7', card: '#0c0c0f' },
  { value: 'contrast', label: 'High contrast', bg: '#000000', fg: '#ffffff', card: '#000' },
];

function section(id: string, title: string, lead: string, ...groups: HTMLElement[]): HTMLElement {
  return h('section', { class: 'sec', id }, h('h2', {}, title), lead ? h('p', { class: 'lead' }, lead) : null, ...groups);
}

function group(...rows: HTMLElement[]): HTMLElement {
  return h('div', { class: 'k-group' }, ...rows);
}

// -- sections ----------------------------------------------------------------

function modesSection(): HTMLElement {
  const list = h('div', { class: 'k-group mode-list' });
  const render = (): void => {
    const order = [...s.modes, ...MODE_ORDER.filter((m) => !s.modes.includes(m))];
    list.replaceChildren(
      ...order.map((id) => {
        const m = MODES[id];
        const on = s.modes.includes(id);
        const r = h('div', { class: `k-row mode-row${on ? '' : ' is-off'}` });
        r.append(
          h('span', { class: 'mode-ico', html: m.icon }),
          h('div', { class: 'k-row-text' }, h('div', { class: 'k-row-title' }, m.title, h('span', { class: 'makes' }, m.makes)), h('div', { class: 'k-row-help' }, m.detail)),
        );
        const ctl = h('div', { class: 'k-row-control' });
        if (on) {
          const up = h('button', { class: 'k-btn icon-btn', type: 'button', 'aria-label': `Move ${m.title} up`, html: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 10l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>' });
          up.disabled = s.modes.indexOf(id) === 0;
          up.addEventListener('click', () => {
            const i = s.modes.indexOf(id);
            const next = [...s.modes];
            [next[i - 1], next[i]] = [next[i] as ModeId, next[i - 1] as ModeId];
            void set('modes', next).then(render);
          });
          ctl.append(up);
        }
        ctl.append(
          switchEl(on, `Pin ${m.title}`, (v) => {
            const next = v ? [...s.modes, id] : s.modes.filter((x) => x !== id);
            if (v && next.length > 4) {
              toast('The strip holds four modes. Unpin one first; the rest live under More.');
              render();
              return;
            }
            if (next.length === 0) {
              toast('Keep at least one mode on.');
              render();
              return;
            }
            void set('modes', next).then(render);
          }),
        );
        r.append(ctl);
        return r;
      }),
    );
  };
  render();
  const roles = chips(ROLES, s.roles, (v) => void set('roles', v));
  const apply = h('button', { class: 'k-btn', type: 'button' }, 'Apply role presets');
  apply.addEventListener('click', () => {
    void saveSettings({ modes: modesForRoles(s.roles), ...presetsForRoles(s.roles) }).then((n) => {
      s = n;
      render();
      toast('Modes and exports set for your roles.');
    });
  });
  return section(
    'modes',
    'Modes',
    'Pin up to four modes to the side panel strip, in order. Everything else stays one tap away under More. Record already covers Network, Debug and Combined.',
    group(row('What do you use Peel It for?', 'Roles pick sensible modes and export files. You can change any of it below.', h('div', { class: 'stack' }, roles, apply), true)),
    list,
  );
}

function outputSection(): HTMLElement {
  const preview = h('div', { class: 'k-row-help k-mono preview' });
  const updatePreview = (): void => {
    const f = buildFileName(s.fileName, { site: 'github.com', component: 'pricing-card', mode: 'peel' }, 'md');
    const folder = s.folder.replace('{site}', 'github.com');
    preview.textContent = `Downloads/${folder ? `${folder}/` : ''}${f}`;
  };
  updatePreview();
  const folder = h('input', { class: 'k-input', value: s.folder, placeholder: 'Peel It/{site}', spellcheck: 'false' });
  folder.addEventListener('change', () => void set('folder', folder.value).then(updatePreview));
  const name = h('input', { class: 'k-input', value: s.fileName, spellcheck: 'false' });
  name.addEventListener('change', () => void set('fileName', name.value).then(updatePreview));
  return section(
    'output',
    'Files and downloads',
    'Where finished files go and what comes with them.',
    group(
      row(
        'When a file is ready',
        'Auto-download saves it straight away. Ask lets you pick a folder each time. Keep in panel downloads nothing until you press Download.',
        segmented(
          [
            { value: 'auto', label: 'Auto-download' },
            { value: 'ask', label: 'Ask where' },
            { value: 'panel', label: 'Keep in panel' },
          ],
          s.delivery,
          (v) => void set('delivery', v),
          'Delivery',
        ),
      ),
      row('Folder inside Downloads', 'Use {site} for one folder per website. Leave empty for Downloads itself.', folder, true),
      row('File name', 'Tokens: {site} {component} {mode} {date} {time}', h('div', { class: 'stack' }, name, preview), true),
      row(
        'Markdown length',
        'Short keeps one example per endpoint and trims long bodies, so the file fits an AI chat. Full keeps everything.',
        segmented(
          [
            { value: 'short', label: 'Short' },
            { value: 'full', label: 'Full' },
            { value: 'both', label: 'Both' },
          ],
          s.mdLength,
          (v) => void set('mdLength', v),
        ),
      ),
      row('Extra files with every recording', 'Each one is written next to the main file.', chips(EXTRAS, s.extras, (v) => void set('extras', v)), true),
      row(
        'Copy to clipboard when done',
        'Ready to paste into your AI. "Prompt" wraps the file in an instruction for your chosen agent.',
        select(
          [
            { value: 'off', label: 'Off' },
            { value: 'md', label: 'The markdown' },
            { value: 'prompt', label: 'Markdown + prompt' },
          ],
          s.copyOnDone,
          (v) => void set('copyOnDone', v),
        ),
      ),
    ),
  );
}

function appearanceSection(): HTMLElement {
  const themes = h('div', { class: 'themes', role: 'radiogroup', 'aria-label': 'Theme' });
  const paint = (): void => {
    for (const b of themes.querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset['v'] === s.theme));
  };
  for (const t of THEMES) {
    const b = h(
      'button',
      { type: 'button', role: 'radio', class: 'theme', 'data-v': t.value },
      h('span', { class: 'theme-art', style: `background:${t.bg}` }, h('span', { class: 'theme-card', style: `background:${t.card}` }, h('i', { style: `background:${t.fg}` }), h('i', { style: `background:${t.fg};width:60%` }))),
      h('span', { class: 'theme-name' }, t.label),
    );
    b.addEventListener('click', () => {
      void set('theme', t.value).then(paint);
      spring(b, { scale: [0.94, 1] });
    });
    themes.append(b);
  }
  paint();
  const sw = h('div', { class: 'k-swatches', role: 'radiogroup', 'aria-label': 'Accent' });
  for (const [k, v] of Object.entries(ACCENTS) as [Accent, (typeof ACCENTS)[Accent]][]) {
    const b = h('button', { type: 'button', class: 'k-swatch', title: v.label, 'aria-label': v.label, 'aria-pressed': String(s.accent === k), style: `background:${k === 'graphite' ? `linear-gradient(135deg, ${v.light} 50%, ${v.dark} 50%)` : v.light};color:${v.light}` });
    b.addEventListener('click', () => {
      for (const x of sw.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
      void set('accent', k);
    });
    sw.append(b);
  }
  return section(
    'appearance',
    'Appearance',
    'Applies to the side panel, this page and the on-page cards.',
    group(
      row('Theme', '', themes, true),
      row('Accent', 'Buttons, switches and highlights.', sw),
      row(
        'Density',
        '',
        segmented(
          [
            { value: 'comfortable', label: 'Comfortable' },
            { value: 'compact', label: 'Compact' },
          ],
          s.density,
          (v) => void set('density', v),
        ),
      ),
      row(
        'Text size',
        '',
        segmented(
          [
            { value: 13, label: 'Small' },
            { value: 14, label: 'Default' },
            { value: 15, label: 'Large' },
          ],
          s.fontSize,
          (v) => void set('fontSize', v as 13 | 14 | 15),
        ),
      ),
      row(
        'Motion',
        'System follows your OS "reduce motion" setting.',
        segmented(
          [
            { value: 'system', label: 'System' },
            { value: 'full', label: 'Full' },
            { value: 'reduced', label: 'Reduced' },
            { value: 'off', label: 'Off' },
          ],
          s.motion,
          (v) => void set('motion', v),
        ),
      ),
      row('Glass materials', 'Frosted, translucent bars and sheets. Turn off for flat colours.', switchEl(s.glass, 'Glass', (v) => void set('glass', v))),
    ),
  );
}

function recorderSection(): HTMLElement {
  const filter = h('input', { class: 'k-input', value: s.netFilter, placeholder: 'e.g. /api/ or graphql', spellcheck: 'false' });
  filter.addEventListener('change', () => void set('netFilter', filter.value));
  return section(
    'recorder',
    'Network and Debug',
    'Defaults for the start card. You can still change them each time.',
    group(
      row(
        'Record',
        'API only skips images, fonts, styles and scripts.',
        segmented(
          [
            { value: 'all', label: 'Everything' },
            { value: 'api', label: 'API calls only' },
          ],
          s.netScope,
          (v) => void set('netScope', v),
        ),
      ),
      row('Default filter', 'Only calls whose URL contains this text are kept.', filter, true),
      row(
        'Reload before recording',
        'Reloading catches the calls a page makes while it loads.',
        segmented(
          [
            { value: 'ask', label: 'Ask' },
            { value: 'always', label: 'Always' },
            { value: 'never', label: 'Never' },
          ],
          s.netReload,
          (v) => void set('netReload', v),
        ),
      ),
      row(
        'Console in Debug mode',
        '',
        segmented(
          [
            { value: 'errors', label: 'Errors and warnings' },
            { value: 'all', label: 'Every message' },
          ],
          s.consoleLevels,
          (v) => void set('consoleLevels', v),
        ),
      ),
      row('Ignore third-party noise', 'Ads, analytics and extension errors go in a folded section instead of the causes list.', switchEl(s.ignoreThirdParty, 'Ignore third-party noise', (v) => void set('ignoreThirdParty', v))),
      row(
        'Keep cookie and token values',
        'Off: secrets are replaced with a fingerprint like <withheld #a1b2c3>, so you can still follow them between calls. On: real values go in the file. Only turn on for your own sites.',
        switchEl(s.keepSecrets, 'Keep secrets', (v) => void set('keepSecrets', v)),
      ),
    ),
  );
}

function privacySection(): HTMLElement {
  const blocked = h('textarea', { class: 'k-textarea', placeholder: 'mybank.com\nmail.google.com', spellcheck: 'false' });
  blocked.value = s.blockedSites.join('\n');
  blocked.addEventListener('change', () => void set('blockedSites', blocked.value.split(/[\s,]+/).filter(Boolean)));
  return section(
    'privacy',
    'Privacy',
    'Peel It runs entirely in your browser. Nothing is sent anywhere; files only go to your Downloads folder.',
    group(
      row(
        'Keep history',
        'Captures in the side panel.',
        select(
          [
            { value: 'session', label: 'Until Chrome closes' },
            { value: '7d', label: '7 days' },
            { value: 'forever', label: 'Until I delete them' },
          ],
          s.history,
          (v) => void set('history', v),
        ),
      ),
      row(
        'Redaction',
        'Strict also masks emails, phone numbers and long IDs in bodies.',
        segmented(
          [
            { value: 'standard', label: 'Standard' },
            { value: 'strict', label: 'Strict' },
          ],
          s.redaction,
          (v) => void set('redaction', v),
        ),
      ),
      row('Never run on these sites', 'One domain per line. Subdomains are included.', blocked, true),
    ),
  );
}

function agentsSection(): HTMLElement {
  const agentSel = select(
    (Object.entries(AGENT_LABEL) as [Agent, string][]).map(([value, label]) => ({ value, label })),
    s.agent,
    (v) => void set('agent', v),
  );
  const install = h('button', { class: 'k-btn k-btn-primary', type: 'button' }, 'Choose project folder…');
  const result = h('div', { class: 'k-row-help k-mono' });
  install.addEventListener('click', () => {
    void (async () => {
      try {
        const latest = await latestDesign();
        const written = await pickAndInstall(s.agent, latest);
        if (written === null) return;
        result.textContent = `Wrote ${written.join(', ')}`;
        toast(`Installed for ${AGENT_LABEL[s.agent]}`);
      } catch (err) {
        result.textContent = err instanceof Error ? err.message : String(err);
      }
    })();
  });
  const mcp = h('pre', { class: 'code' }, `{
  "mcpServers": {
    "peel-it": {
      "command": "node",
      "args": ["<path to peel-it>/mcp/peel-it-mcp.mjs"]
    }
  }
}`);
  return section(
    'agents',
    'AI agents',
    'Teach your coding agent what Peel It files are, so you can just say "fix the bug in peel/".',
    group(
      row('Your agent', 'Used for the copy-with-prompt option and the install below.', agentSel),
      row('Install into a project', 'Writes the agent’s rules or skill file and a peel/ inbox. If you ran Design mode this session, DESIGN.md and the tokens go in too.', h('div', { class: 'stack' }, install, result), true),
      row('MCP server', 'Lets Claude Code, Cursor and other MCP clients list, search and read your captures from the Peel It downloads folder. Add this to your MCP config:', mcp, true),
    ),
  );
}

async function latestDesign(): Promise<{ name: string; text?: string }[]> {
  const got = await chrome.storage.session.get('peel:design:index');
  const ids = (got['peel:design:index'] as string[] | undefined) ?? [];
  const last = ids[ids.length - 1];
  if (!last) return [];
  const rec = (await chrome.storage.session.get(`peel:design:${last}`))[`peel:design:${last}`] as { files?: { name: string; text?: string }[] } | undefined;
  return rec?.files ?? [];
}

function shortcutsSection(): HTMLElement {
  const g = group();
  void chrome.commands.getAll().then((cmds) => {
    for (const c of cmds) {
      if (!c.description) continue;
      g.append(row(c.description, '', h('span', { class: 'k-kbd' }, c.shortcut || 'Not set')));
    }
    const edit = h('button', { class: 'k-btn', type: 'button' }, 'Change shortcuts');
    edit.addEventListener('click', () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
    g.append(row('Chrome manages shortcuts', 'Ctrl K in the side panel opens the command palette.', edit));
  });
  return section('shortcuts', 'Shortcuts', '', g);
}

function dataSection(): HTMLElement {
  const exp = h('button', { class: 'k-btn', type: 'button' }, 'Export settings');
  exp.addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' }));
    void chrome.downloads.download({ url, filename: 'peel-it-settings.json', saveAs: true });
  });
  const file = h('input', { type: 'file', accept: 'application/json', hidden: '' });
  const imp = h('button', { class: 'k-btn', type: 'button' }, 'Import…');
  imp.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    if (!f) return;
    void f.text().then(async (t) => {
      try {
        const next = normalizeSettings(JSON.parse(t));
        await chrome.storage.sync.set({ [SETTINGS_KEY]: next });
        location.reload();
      } catch {
        toast('That file is not a Peel It settings file.');
      }
    });
  });
  const reset = h('button', { class: 'k-btn k-btn-danger', type: 'button' }, 'Reset all settings');
  reset.addEventListener('click', () => {
    if (reset.dataset['armed'] !== '1') {
      reset.dataset['armed'] = '1';
      reset.textContent = 'Press again to reset';
      window.setTimeout(() => {
        reset.dataset['armed'] = '';
        reset.textContent = 'Reset all settings';
      }, 3000);
      return;
    }
    void chrome.storage.sync.set({ [SETTINGS_KEY]: { ...DEFAULTS, onboarded: true } }).then(() => location.reload());
  });
  const tour = h('button', { class: 'k-btn', type: 'button' }, 'Run setup again');
  tour.addEventListener('click', () => void chrome.tabs.create({ url: chrome.runtime.getURL('src/onboarding/index.html') }));
  return section('data', 'Data', '', group(row('Back up or move your settings', 'Settings also sync through your Chrome profile.', h('div', { class: 'k-row-control' }, exp, imp, file)), row('Setup', 'The first-run guide.', tour), row('Start over', '', reset)));
}

// -- page ---------------------------------------------------------------------

const SECTIONS: [string, string, () => HTMLElement][] = [
  ['modes', 'Modes', modesSection],
  ['output', 'Files', outputSection],
  ['appearance', 'Appearance', appearanceSection],
  ['recorder', 'Network & Debug', recorderSection],
  ['privacy', 'Privacy', privacySection],
  ['agents', 'AI agents', agentsSection],
  ['shortcuts', 'Shortcuts', shortcutsSection],
  ['data', 'Data', dataSection],
];

async function main(): Promise<void> {
  s = await bindAppearance();
  s = await loadSettings();
  for (const [id, label] of SECTIONS) {
    const a = h('a', { href: `#${id}` }, label);
    nav.append(a);
  }
  content.replaceChildren(...SECTIONS.map(([, , build]) => build()));
  const links = [...nav.querySelectorAll('a')];
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        for (const l of links) l.classList.toggle('on', l.getAttribute('href') === `#${e.target.id}`);
      }
    },
    { rootMargin: '-30% 0px -60% 0px' },
  );
  for (const sec of content.querySelectorAll('section')) io.observe(sec);
  content.querySelectorAll('section').forEach((sec, i) => spring(sec, { opacity: [0, 1], y: [14, 0] }, { delay: i * 0.04 }));
  if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
}

void main();
