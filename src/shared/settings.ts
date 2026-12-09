/**
 * Peel It settings (v1.0): one typed store shared by the worker, the
 * side panel, the options page, onboarding and the content scripts.
 *
 * Saved in chrome.storage.sync so they follow the user across Chrome
 * profiles. Every reader goes through loadSettings(), which merges the
 * stored object over DEFAULTS and migrates older shapes, so a missing
 * or malformed key can never break a capture.
 */

export const SETTINGS_KEY = 'peel:settings';
export const SETTINGS_VERSION = 2;

export type ModeId = 'peel' | 'record' | 'design' | 'network' | 'debug' | 'combined' | 'raw' | 'learn';
export const ALL_MODES: ModeId[] = ['peel', 'record', 'design', 'network', 'debug', 'combined', 'raw', 'learn'];
/** The three front-door modes (v1.1). The rest live under More, or pinned. */
export const FRONT_MODES: ModeId[] = ['peel', 'record', 'design'];

export type Role = 'builder' | 'learner' | 'designer' | 'reverse' | 'qa';
export type Delivery = 'auto' | 'ask' | 'panel';
export type Theme = 'system' | 'light' | 'dark' | 'midnight' | 'contrast';
export type Accent = 'graphite' | 'blue' | 'violet' | 'green' | 'orange' | 'pink';
export type MotionPref = 'system' | 'full' | 'reduced' | 'off';
export type Agent = 'claude' | 'cursor' | 'codex' | 'windsurf' | 'copilot' | 'chat';
export type MdLength = 'short' | 'full' | 'both';
export type ExtraFile =
  | 'design'
  | 'skill'
  | 'evidence'
  | 'screenshot'
  | 'har'
  | 'openapi'
  | 'types'
  | 'postman'
  | 'repro'
  | 'raw';

export interface Settings {
  version: number;
  /** False until onboarding finishes (or is skipped). */
  onboarded: boolean;
  roles: Role[];
  /** Modes shown in the panel, in this order. */
  modes: ModeId[];
  // Output
  delivery: Delivery;
  /** Subfolder under Downloads; '' = Downloads root. {site} is replaced. */
  folder: string;
  /** File name pattern; tokens {site} {component} {mode} {date} {time}. */
  fileName: string;
  mdLength: MdLength;
  extras: ExtraFile[];
  copyOnDone: 'off' | 'md' | 'prompt';
  // Agent
  agent: Agent;
  // Appearance
  theme: Theme;
  accent: Accent;
  density: 'comfortable' | 'compact';
  motion: MotionPref;
  fontSize: 13 | 14 | 15;
  glass: boolean;
  // Network
  netScope: 'all' | 'api';
  netFilter: string;
  netReload: 'ask' | 'always' | 'never';
  keepSecrets: boolean;
  // Debug
  consoleLevels: 'errors' | 'all';
  ignoreThirdParty: boolean;
  // Privacy
  history: 'session' | '7d' | 'forever';
  redaction: 'standard' | 'strict';
  blockedSites: string[];
}

export const DEFAULTS: Settings = {
  version: SETTINGS_VERSION,
  onboarded: false,
  roles: ['builder'],
  modes: ['peel', 'record', 'design'],
  delivery: 'auto',
  folder: 'Peel It/{site}',
  fileName: '{site}_{component}_{mode}_{date}',
  mdLength: 'short',
  extras: [],
  copyOnDone: 'off',
  agent: 'claude',
  theme: 'system',
  accent: 'graphite',
  density: 'comfortable',
  motion: 'system',
  fontSize: 14,
  glass: true,
  netScope: 'all',
  netFilter: '',
  netReload: 'ask',
  keepSecrets: false,
  consoleLevels: 'errors',
  ignoreThirdParty: true,
  history: 'session',
  redaction: 'standard',
  blockedSites: [],
};

const ENUMS: Partial<Record<keyof Settings, readonly unknown[]>> = {
  delivery: ['auto', 'ask', 'panel'],
  mdLength: ['short', 'full', 'both'],
  copyOnDone: ['off', 'md', 'prompt'],
  agent: ['claude', 'cursor', 'codex', 'windsurf', 'copilot', 'chat'],
  theme: ['system', 'light', 'dark', 'midnight', 'contrast'],
  accent: ['graphite', 'blue', 'violet', 'green', 'orange', 'pink'],
  density: ['comfortable', 'compact'],
  motion: ['system', 'full', 'reduced', 'off'],
  fontSize: [13, 14, 15],
  netScope: ['all', 'api'],
  netReload: ['ask', 'always', 'never'],
  consoleLevels: ['errors', 'all'],
  history: ['session', '7d', 'forever'],
  redaction: ['standard', 'strict'],
};

const ROLES: Role[] = ['builder', 'learner', 'designer', 'reverse', 'qa'];
const EXTRAS: ExtraFile[] = ['design', 'skill', 'evidence', 'screenshot', 'har', 'openapi', 'types', 'postman', 'repro', 'raw'];

/** Merge an unknown stored value over DEFAULTS, dropping anything invalid (pure). */
export function normalizeSettings(raw: unknown): Settings {
  const out: Settings = { ...DEFAULTS, roles: [...DEFAULTS.roles], modes: [...DEFAULTS.modes], extras: [], blockedSites: [] };
  if (raw === null || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  const rec = out as unknown as Record<string, unknown>;
  for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    const v = r[key];
    if (v === undefined) continue;
    const allowed = ENUMS[key];
    if (allowed) {
      if (allowed.includes(v)) rec[key] = v;
      continue;
    }
    const d = DEFAULTS[key];
    if (typeof d === 'boolean' && typeof v === 'boolean') rec[key] = v;
    else if (typeof d === 'string' && typeof v === 'string') rec[key] = v.slice(0, 200);
    else if (typeof d === 'number' && typeof v === 'number' && Number.isFinite(v)) rec[key] = v;
  }
  const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  if (Array.isArray(r['roles'])) out.roles = strList(r['roles']).filter((x): x is Role => (ROLES as string[]).includes(x));
  if (Array.isArray(r['modes'])) {
    const modes = strList(r['modes']).filter((x): x is ModeId => (ALL_MODES as string[]).includes(x));
    out.modes = [...new Set(modes)];
    // v1 -> v2: the old strip listed every mode. Start from the three front
    // doors and keep anything the person had pinned that Record does not cover.
    const was = typeof r['version'] === 'number' ? r['version'] : 1;
    if (was < 2 && !out.modes.includes('record')) {
      const keep = out.modes.filter((m) => m === 'learn' || m === 'raw');
      out.modes = [...FRONT_MODES, ...keep].slice(0, 4);
    }
  }
  if (Array.isArray(r['extras'])) out.extras = [...new Set(strList(r['extras']).filter((x): x is ExtraFile => (EXTRAS as string[]).includes(x)))];
  out.blockedSites = strList(r['blockedSites'])
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0)
    .slice(0, 200);
  out.version = SETTINGS_VERSION;
  return out;
}

/** Modes a role turns on in onboarding, in the order they are shown. */
export function modesForRoles(roles: Role[]): ModeId[] {
  const order: ModeId[] = [];
  const add = (...m: ModeId[]): void => {
    for (const x of m) if (!order.includes(x)) order.push(x);
  };
  for (const role of roles) {
    if (role === 'builder') add('peel', 'record', 'design');
    if (role === 'learner') add('peel', 'learn', 'design');
    if (role === 'designer') add('design', 'peel');
    if (role === 'reverse') add('record', 'network', 'peel', 'raw');
    if (role === 'qa') add('record', 'debug', 'peel');
  }
  if (order.length === 0) add(...FRONT_MODES);
  return order.slice(0, 4);
}

/** Settings each role changes beyond the mode list. */
export function presetsForRoles(roles: Role[]): Partial<Settings> {
  const p: Partial<Settings> = {};
  const extras = new Set<ExtraFile>();
  if (roles.includes('reverse')) {
    p.netScope = 'api';
    extras.add('openapi').add('types').add('har');
  }
  if (roles.includes('qa')) extras.add('repro');
  if (roles.includes('designer')) extras.add('design').add('skill');
  if (roles.includes('builder')) extras.add('design');
  p.extras = [...extras];
  return p;
}

// -- chrome storage (thin; everything above is pure and tested) ---------

export async function loadSettings(): Promise<Settings> {
  try {
    const got = await chrome.storage.sync.get(SETTINGS_KEY);
    return normalizeSettings(got[SETTINGS_KEY]);
  } catch {
    return normalizeSettings(null);
  }
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await loadSettings();
  const next = normalizeSettings({ ...current, ...patch });
  await chrome.storage.sync.set({ [SETTINGS_KEY]: next });
  return next;
}

export function onSettingsChanged(fn: (s: Settings) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && SETTINGS_KEY in changes) fn(normalizeSettings(changes[SETTINGS_KEY]?.newValue));
  });
}

// -- appearance -----------------------------------------------------------

export const ACCENTS: Record<Accent, { light: string; dark: string; label: string }> = {
  graphite: { light: '#1d1d1f', dark: '#f5f5f7', label: 'Graphite' },
  blue: { light: '#0071e3', dark: '#2997ff', label: 'Blue' },
  violet: { light: '#7d3cf0', dark: '#a580ff', label: 'Violet' },
  green: { light: '#1f8a3d', dark: '#32d074', label: 'Green' },
  orange: { light: '#d9650b', dark: '#ff9f40', label: 'Orange' },
  pink: { light: '#d6246e', dark: '#ff5fa2', label: 'Pink' },
};

/** Resolve 'system' against the OS preference (pure). */
export function resolveTheme(theme: Theme, prefersDark: boolean): Exclude<Theme, 'system'> {
  if (theme === 'system') return prefersDark ? 'dark' : 'light';
  return theme;
}

/** Apply theme, accent, density, font size and motion to a document root. */
export function applyAppearance(s: Settings, root: HTMLElement = document.documentElement): void {
  const prefersDark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  const prefersReduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const theme = resolveTheme(s.theme, prefersDark);
  root.dataset['theme'] = theme;
  root.dataset['density'] = s.density;
  root.dataset['accent'] = s.accent;
  root.dataset['glass'] = s.glass ? 'on' : 'off';
  const motion = s.motion === 'system' ? (prefersReduced ? 'reduced' : 'full') : s.motion;
  root.dataset['motion'] = motion;
  const dark = theme !== 'light';
  const accent = ACCENTS[s.accent];
  const a = dark ? accent.dark : accent.light;
  root.style.setProperty('--peel-accent', a);
  root.style.setProperty('--peel-font-size', `${s.fontSize}px`);
}

/** Live-apply appearance on a page and follow OS and settings changes. */
export async function bindAppearance(root: HTMLElement = document.documentElement): Promise<Settings> {
  let current = await loadSettings();
  applyAppearance(current, root);
  onSettingsChanged((s) => {
    current = s;
    applyAppearance(s, root);
  });
  if (typeof matchMedia === 'function') {
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyAppearance(current, root));
  }
  return current;
}

/** True when a host is on the user's blocked list (exact host or parent domain). */
export function isBlockedHost(host: string, blocked: string[]): boolean {
  const h = host.toLowerCase().replace(/^www\./, '');
  return blocked.some((b) => {
    const d = b.replace(/^\*\./, '').replace(/^www\./, '');
    return h === d || h.endsWith(`.${d}`);
  });
}
