import type { ModeId } from '../shared/settings';

/** What each mode is called, does and makes. Shared by every page. */
export interface ModeInfo {
  id: ModeId;
  title: string;
  tagline: string;
  detail: string;
  makes: string;
  key: string;
  icon: string;
}

const s = (d: string, w = 1.6): string =>
  `<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export const MODES: Record<ModeId, ModeInfo> = {
  peel: {
    id: 'peel',
    title: 'Peel',
    tagline: 'Any element or region',
    detail: 'Click an element or drag over a region. Peel It measures the DOM, styles, scripts and network behind it and writes one component file any AI can explain or rebuild from.',
    makes: 'Component file',
    key: 'Alt L',
    icon: s('M3.5 7V4.5a1 1 0 0 1 1-1H7M13 3.5h2.5a1 1 0 0 1 1 1V7M16.5 13v2.5a1 1 0 0 1-1 1H13M7 16.5H4.5a1 1 0 0 1-1-1V13'),
  },
  record: {
    id: 'record',
    title: 'Record',
    tagline: 'Network, errors and UI, linked',
    detail: 'Use the page while Peel It records every call, error and click. Press Mark bug when something breaks, or peel a component to link it. You get one file: a bug report when something failed, otherwise the API map.',
    makes: 'Full report',
    key: 'Alt ⇧ L',
    icon: '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="10" cy="10" r="2.6" fill="currentColor"/></svg>',
  },
  network: {
    id: 'network',
    title: 'Network',
    tagline: 'Every call, in full',
    detail: 'Records every request the tab makes while you use it, with headers, bodies, the click that caused it and the UI it changed. Writes a story, an API map and the auth flow.',
    makes: 'Calls · API map',
    key: '',
    icon: s('M2.5 7h11M10 3.5 13.5 7 10 10.5M17.5 13h-11M10 9.5 6.5 13l3.5 3.5'),
  },
  debug: {
    id: 'debug',
    title: 'Debug',
    tagline: 'One-click bug report',
    detail: 'Reproduce the bug and press Mark when it happens. Peel It ranks the likely causes from console, network and timing, and writes a report an AI agent can act on.',
    makes: 'Bug report · repro test',
    key: 'Alt ⇧ D',
    icon: s('M7 6.5a3 3 0 0 1 6 0M6 8.5h8v4a4 4 0 0 1-8 0zM10 9v7M3 9.5h3M14 9.5h3M3.5 14.5 6 13.5M16.5 14.5 14 13.5M4 5l2.5 2M16 5l-2.5 2'),
  },
  combined: {
    id: 'combined',
    title: 'Combined',
    tagline: 'UI + network, linked',
    detail: 'Peel a component while the recorder runs. Every call is tied to the element and click that caused it, in one full report.',
    makes: 'Full report',
    key: '',
    icon: s('M3.5 6.5V4.5a1 1 0 0 1 1-1h2M3.5 11v4.5a1 1 0 0 0 1 1H9M12 6h5M14.5 3.5 17 6l-2.5 2.5M17 13h-5M14.5 10.5 12 13l2.5 2.5'),
  },
  design: {
    id: 'design',
    title: 'Design',
    tagline: 'Whole-page design system',
    detail: 'Scans every visible element and writes the page’s tokens: DESIGN.md (Google spec), SKILL.md for coding agents, tokens.json, CSS variables, a Tailwind preset and a palette.',
    makes: 'DESIGN.md · SKILL.md',
    key: '',
    icon: s('M10 3a7 7 0 1 0 0 14c1 0 1.5-.7 1.5-1.5 0-1.2-1-1.5-1-2.5 0-.8.7-1.5 1.5-1.5H14a3 3 0 0 0 3-3C17 5.6 14 3 10 3zM6.5 9.5h.01M8.5 6.5h.01M12 6.5h.01', 1.6),
  },
  raw: {
    id: 'raw',
    title: 'Raw',
    tagline: 'Everything, unfiltered',
    detail: 'No filters, no summaries. Every call, console line and screenshot in one zip with HAR, OpenAPI, types, Postman and the JSON. Secrets stay masked unless you opt in.',
    makes: 'One .zip',
    key: '',
    icon: s('M4 6.5 10 3l6 3.5v7L10 17l-6-3.5zM4 6.5 10 10l6-3.5M10 10v7'),
  },
  learn: {
    id: 'learn',
    title: 'Learn',
    tagline: 'How was this built?',
    detail: 'Peel any part of a site and get a lesson instead of a spec: the concepts it uses, how they fit, and small exercises to build it yourself.',
    makes: 'Lesson MD',
    key: '',
    icon: s('M2.5 7.5 10 4l7.5 3.5L10 11zM5.5 9v4c0 1.2 2 2.5 4.5 2.5s4.5-1.3 4.5-2.5V9M17.5 7.5V12'),
  },
};

export const MODE_ORDER: ModeId[] = ['peel', 'record', 'design', 'network', 'debug', 'combined', 'raw', 'learn'];
