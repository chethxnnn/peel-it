import '@fontsource-variable/inter/wght.css';
import '../design/tokens.css';
import '../ui/kit.css';
import './onboarding.css';
import { animate } from 'motion';
import { h, motionOn, segmented, spring } from '../ui/controls';
import { MODES, MODE_ORDER } from '../ui/modes';
import { AGENT_LABEL } from '../shared/agents';
import {
  bindAppearance,
  modesForRoles,
  presetsForRoles,
  saveSettings,
  type Agent,
  type Delivery,
  type ModeId,
  type Role,
  type Settings,
  type Theme,
} from '../shared/settings';

/**
 * First-run setup (v1.0): six short steps that personalise which modes
 * the panel shows, where files go, which agent you use and how it looks.
 * Every choice can be changed later in Settings. Skipping keeps defaults.
 */

const stage = document.querySelector('.ob-stage') as HTMLElement;
const next = document.querySelector('.ob-next') as HTMLButtonElement;
const back = document.querySelector('.ob-back') as HTMLButtonElement;
const skip = document.querySelector('.ob-skip') as HTMLButtonElement;
const bar = document.querySelector('.ob-progress span') as HTMLElement;

const draft: { roles: Role[]; modes: ModeId[]; delivery: Delivery; agent: Agent; theme: Theme } = {
  roles: [],
  modes: [],
  delivery: 'auto',
  agent: 'claude',
  theme: 'system',
};
let modesTouched = false;
let step = 0;

const ROLE_CARDS: { id: Role; title: string; text: string; glyph: ModeId }[] = [
  { id: 'builder', title: 'I build things', text: 'Rebuild components, fix bugs, ship faster with an AI agent.', glyph: 'peel' },
  { id: 'learner', title: 'I’m learning', text: 'See how real sites are made, step by step.', glyph: 'learn' },
  { id: 'designer', title: 'I design', text: 'Pull tokens and design systems from any site.', glyph: 'design' },
  { id: 'reverse', title: 'I explore APIs', text: 'Map endpoints, auth and data flow behind a UI.', glyph: 'network' },
  { id: 'qa', title: 'I test and debug', text: 'One-click bug reports an agent can act on.', glyph: 'debug' },
];

function heading(kicker: string, title: string, lead: string): HTMLElement {
  return h('header', { class: 'ob-head' }, h('p', { class: 'ob-kicker' }, kicker), h('h1', {}, title), h('p', { class: 'ob-lead' }, lead));
}

function welcome(): HTMLElement {
  const logo = h('img', { class: 'ob-logo', src: chrome.runtime.getURL('public/icons/icon-128.png'), width: '112', height: '112', alt: '' });
  const wrap = h(
    'div',
    { class: 'ob-welcome' },
    logo,
    heading('Welcome', 'Peel any website open.', 'Point at anything on a page and get a file your AI can rebuild, explain or debug from. Measured, not guessed. Everything stays in your browser.'),
    h(
      'div',
      { class: 'ob-trio' },
      ...[
        ['Peel', 'Any element → component file'],
        ['Record', 'Calls, errors, clicks → full report'],
        ['Design', 'Whole page → DESIGN.md'],
      ].map(([a, b]) => h('div', { class: 'ob-tri' }, h('b', {}, a as string), h('span', {}, b as string))),
    ),
  );
  if (motionOn()) {
    animate(logo, { rotate: [-12, 0], scale: [0.6, 1], opacity: [0, 1] } as never, { type: 'spring', stiffness: 260, damping: 16 } as never);
    wrap.querySelectorAll('.ob-tri').forEach((n, i) => spring(n, { opacity: [0, 1], y: [16, 0] }, { delay: 0.25 + i * 0.07 }));
  }
  return wrap;
}

function roles(): HTMLElement {
  const grid = h('div', { class: 'ob-roles' });
  for (const r of ROLE_CARDS) {
    const b = h('button', { type: 'button', class: 'ob-role', 'aria-pressed': String(draft.roles.includes(r.id)) }, h('span', { class: 'ob-glyph', html: MODES[r.glyph].icon }), h('b', {}, r.title), h('span', {}, r.text));
    b.addEventListener('click', () => {
      draft.roles = draft.roles.includes(r.id) ? draft.roles.filter((x) => x !== r.id) : [...draft.roles, r.id];
      b.setAttribute('aria-pressed', String(draft.roles.includes(r.id)));
      spring(b, { scale: [0.96, 1] }, { stiffness: 500, damping: 18 });
      if (!modesTouched) draft.modes = modesForRoles(draft.roles);
    });
    grid.append(b);
  }
  return h('div', {}, heading('Step 1 of 4', 'What brings you here?', 'Pick all that fit. This only chooses sensible starting modes and files.'), grid);
}

function modes(): HTMLElement {
  if (draft.modes.length === 0) draft.modes = modesForRoles(draft.roles);
  const list = h('div', { class: 'ob-modes' });
  for (const id of MODE_ORDER) {
    const m = MODES[id];
    const b = h(
      'button',
      { type: 'button', class: 'ob-mode', 'aria-pressed': String(draft.modes.includes(id)) },
      h('span', { class: 'ob-mode-ico', html: m.icon }),
      h('span', { class: 'ob-mode-text' }, h('b', {}, m.title), h('span', {}, m.tagline)),
      h('span', { class: 'ob-check', html: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' }),
    );
    b.title = m.detail;
    b.addEventListener('click', () => {
      modesTouched = true;
      draft.modes = draft.modes.includes(id) ? draft.modes.filter((x) => x !== id) : [...draft.modes, id];
      if (draft.modes.length === 0) draft.modes = [id];
      b.setAttribute('aria-pressed', String(draft.modes.includes(id)));
    });
    list.append(b);
  }
  return h('div', {}, heading('Step 2 of 4', 'Your modes', 'These show in the side panel. Hover one to see what it does. You can reorder them later in Settings.'), list);
}

function files(): HTMLElement {
  const agents = h('div', { class: 'ob-agents' });
  for (const [id, label] of Object.entries(AGENT_LABEL) as [Agent, string][]) {
    const b = h('button', { type: 'button', class: 'k-chip', 'aria-pressed': String(draft.agent === id) }, label);
    b.addEventListener('click', () => {
      draft.agent = id;
      for (const x of agents.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
    });
    agents.append(b);
  }
  return h(
    'div',
    {},
    heading('Step 3 of 4', 'Where should files go?', 'Peel It writes markdown files made for AI. Choose how you get them.'),
    h(
      'div',
      { class: 'ob-block' },
      h('label', {}, 'When a file is ready'),
      segmented(
        [
          { value: 'auto', label: 'Download automatically' },
          { value: 'ask', label: 'Ask me where' },
          { value: 'panel', label: 'Keep in the panel' },
        ],
        draft.delivery,
        (v) => {
          draft.delivery = v;
        },
      ),
      h('p', { class: 'k-row-help' }, 'Files go to Downloads/Peel It/<site>/. Change the folder and name pattern in Settings.'),
    ),
    h('div', { class: 'ob-block' }, h('label', {}, 'Which AI do you mostly use?'), agents, h('p', { class: 'k-row-help' }, 'Settings can install Peel It’s instructions into your project, so your agent understands every file.')),
  );
}

function look(): HTMLElement {
  const opts: { value: Theme; label: string }[] = [
    { value: 'system', label: 'System' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'midnight', label: 'Midnight' },
  ];
  return h(
    'div',
    {},
    heading('Step 4 of 4', 'Make it yours', 'Pick a look. Accent, density, motion and text size are in Settings.'),
    h(
      'div',
      { class: 'ob-block' },
      segmented(opts, draft.theme, (v) => {
        draft.theme = v;
        void saveSettings({ theme: v });
      }),
    ),
  );
}

function done(): HTMLElement {
  const keys = [
    ['Peel an element', 'Alt L'],
    ['Record the network', 'Alt ⇧ L'],
    ['Debug a bug', 'Alt ⇧ D'],
    ['Command palette (panel)', 'Ctrl K'],
  ];
  const tick = h('div', { class: 'ob-done-mark', html: '<svg viewBox="0 0 52 52" width="64" height="64"><circle cx="26" cy="26" r="24" fill="var(--peel-ok)"/><path d="M15 27l7 7 15-16" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" pathLength="1" class="ob-tick"/></svg>' });
  if (motionOn()) spring(tick, { scale: [0.4, 1], opacity: [0, 1] }, { stiffness: 300, damping: 14 });
  return h(
    'div',
    { class: 'ob-welcome' },
    tick,
    heading('All set', 'You’re ready to peel.', 'Pin Peel It from the puzzle-piece menu so it’s one click away. Then open any site and try it.'),
    h('div', { class: 'ob-keys' }, ...keys.map(([a, b]) => h('div', { class: 'ob-key' }, h('span', {}, a as string), h('span', { class: 'k-kbd' }, b as string)))),
  );
}

const STEPS = [welcome, roles, modes, files, look, done];

function render(dir: 1 | -1): void {
  const view = STEPS[step]!();
  stage.replaceChildren(view);
  if (motionOn()) spring(view, { opacity: [0, 1], x: [dir * 28, 0] }, { stiffness: 380, damping: 36 });
  back.style.visibility = step === 0 || step === STEPS.length - 1 ? 'hidden' : 'visible';
  skip.hidden = step === STEPS.length - 1;
  next.textContent = step === 0 ? 'Get started' : step === STEPS.length - 2 ? 'Finish' : step === STEPS.length - 1 ? 'Open Peel It' : 'Continue';
  spring(bar, { width: `${(step / (STEPS.length - 1)) * 100}%` });
  if (!motionOn()) bar.style.width = `${(step / (STEPS.length - 1)) * 100}%`;
}

async function finish(): Promise<Settings> {
  const roles = draft.roles.length > 0 ? draft.roles : (['builder'] as Role[]);
  const modes = draft.modes.length > 0 ? draft.modes : modesForRoles(roles);
  return saveSettings({ ...presetsForRoles(roles), roles, modes, delivery: draft.delivery, agent: draft.agent, theme: draft.theme, onboarded: true });
}

next.addEventListener('click', () => {
  void (async () => {
    if (step === STEPS.length - 2) await finish();
    if (step === STEPS.length - 1) {
      try {
        const win = await chrome.windows.getCurrent();
        if (win.id !== undefined) await chrome.sidePanel.open({ windowId: win.id });
      } catch {
        // The side panel needs a user gesture in some Chrome versions; the toolbar icon still works.
      }
      return;
    }
    step += 1;
    render(1);
  })();
});
back.addEventListener('click', () => {
  if (step === 0) return;
  step -= 1;
  render(-1);
});
skip.addEventListener('click', () => {
  void saveSettings({ onboarded: true }).then(() => {
    step = STEPS.length - 1;
    render(1);
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) next.click();
  if (e.key === 'ArrowRight' && e.altKey) next.click();
  if (e.key === 'ArrowLeft' && e.altKey) back.click();
});

void bindAppearance().then(() => render(1));
