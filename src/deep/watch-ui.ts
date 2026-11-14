import type { Rect } from '../content/geometry';
import type { RawInteractionLog } from './interactions';

/**
 * The Deep Watch controller (isolated world, one per page).
 *
 * Runs between the worker's deep-begin and deep-end messages:
 * re-finds the peeled component (by its digest root id, else by the
 * capture rect), snapshots its HTML, counts clicks and inputs in and
 * out of it, observes its mutations and visible text changes, and
 * shows a small chip so the user always knows a watch is live and
 * can stop it from the page. At deep-end it harvests the MAIN-world
 * recorder through the tokened postMessage bridge and hands the raw
 * material to the worker, which shapes it before anything is stored.
 *
 * Input VALUES are never recorded - only that an input happened.
 */

interface WatchState {
  jobId: string;
  token: string;
  component: Element | null;
  observer: MutationObserver | null;
  chipHost: HTMLDivElement | null;
  clicksInComponent: number;
  clicksElsewhere: number;
  inputsInComponent: number;
  mutationCount: number;
  textChanges: string[];
  lastText: string;
  componentHtmlBefore: string | null;
  onClick: (event: Event) => void;
  onInput: (event: Event) => void;
}

let active: WatchState | null = null;

function visibleText(el: Element): string {
  return (el as HTMLElement).innerText?.replace(/\s+/g, ' ').trim() ?? '';
}

function findComponent(rootId: string | null, rect: Rect): Element | null {
  if (rootId !== null) {
    const byId = document.getElementById(rootId);
    if (byId !== null) return byId;
  }
  let best: Element | null = null;
  let bestArea = 0;
  for (const el of document.querySelectorAll('body *')) {
    if ((el as HTMLElement).id === 'peel-it-watch-chip-host') continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const overlapX = Math.max(0, Math.min(r.right, rect.x + rect.width) - Math.max(r.left, rect.x));
    const overlapY = Math.max(0, Math.min(r.bottom, rect.y + rect.height) - Math.max(r.top, rect.y));
    const overlap = overlapX * overlapY;
    const area = r.width * r.height;
    if (overlap > area * 0.8 && area > bestArea) {
      best = el;
      bestArea = area;
    }
  }
  return best;
}

function mountChip(onStop: () => void): HTMLDivElement {
  const host = document.createElement('div');
  host.id = 'peel-it-watch-chip-host';
  host.style.cssText =
    'position:fixed;right:16px;bottom:16px;z-index:2147483647;';
  const shadow = host.attachShadow({ mode: 'closed' });
  const chip = document.createElement('div');
  chip.style.cssText =
    'display:flex;align-items:center;gap:10px;padding:9px 12px;border-radius:999px;' +
    'background:rgba(28,28,30,0.88);color:#fff;font:13px -apple-system,"Segoe UI",sans-serif;' +
    'backdrop-filter:blur(20px) saturate(180%);box-shadow:0 8px 28px rgba(0,0,0,0.35);';
  const dot = document.createElement('span');
  dot.style.cssText =
    'width:8px;height:8px;border-radius:50%;background:#f5a623;flex:none;';
  const label = document.createElement('span');
  label.textContent = 'Peel It is watching this component';
  const button = document.createElement('button');
  button.textContent = 'Stop';
  button.style.cssText =
    'border:0;border-radius:999px;padding:4px 12px;background:#0071e3;color:#fff;' +
    'font:600 12px -apple-system,"Segoe UI",sans-serif;cursor:pointer;';
  button.addEventListener('click', onStop);
  chip.append(dot, label, button);
  shadow.append(chip);
  document.documentElement.append(host);
  return host;
}

export function beginWatch(input: {
  jobId: string;
  token: string;
  rootId: string | null;
  rect: Rect;
  onStopRequest: (jobId: string) => void;
}): void {
  endWatchSilently();
  const component = findComponent(input.rootId, input.rect);
  const state: WatchState = {
    jobId: input.jobId,
    token: input.token,
    component,
    observer: null,
    chipHost: null,
    clicksInComponent: 0,
    clicksElsewhere: 0,
    inputsInComponent: 0,
    mutationCount: 0,
    textChanges: [],
    lastText: component ? visibleText(component) : '',
    componentHtmlBefore: component ? component.outerHTML : null,
    onClick: (event) => {
      const target = event.target as Node | null;
      if (component && target && component.contains(target)) {
        state.clicksInComponent += 1;
      } else {
        state.clicksElsewhere += 1;
      }
    },
    onInput: (event) => {
      const target = event.target as Node | null;
      if (component && target && component.contains(target)) {
        state.inputsInComponent += 1;
      }
    },
  };
  document.addEventListener('click', state.onClick, true);
  document.addEventListener('input', state.onInput, true);
  if (component) {
    state.observer = new MutationObserver(() => {
      state.mutationCount += 1;
      const text = visibleText(component);
      if (text !== state.lastText) {
        state.textChanges.push(text);
        state.lastText = text;
      }
    });
    state.observer.observe(component, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }
  state.chipHost = mountChip(() => input.onStopRequest(input.jobId));
  active = state;
}

function endWatchSilently(): void {
  if (active === null) return;
  document.removeEventListener('click', active.onClick, true);
  document.removeEventListener('input', active.onInput, true);
  active.observer?.disconnect();
  active.chipHost?.remove();
  active = null;
}

function harvestRecorder(token: string): Promise<unknown[]> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', onResult);
      resolve([]);
    }, 3000);
    const onResult = (event: MessageEvent): void => {
      if (event.source !== window) return;
      const data = event.data as { type?: string; token?: string; records?: unknown[] } | null;
      if (!data || data.type !== 'peel:deep-harvest-result' || data.token !== token) return;
      clearTimeout(timer);
      window.removeEventListener('message', onResult);
      resolve(Array.isArray(data.records) ? data.records : []);
    };
    window.addEventListener('message', onResult);
    window.postMessage({ type: 'peel:deep-harvest', token }, '*');
  });
}

export async function endWatch(token: string): Promise<{
  rawRecords: unknown[];
  interactions: RawInteractionLog | null;
  componentFound: boolean;
}> {
  if (active === null || active.token !== token) {
    return { rawRecords: [], interactions: null, componentFound: false };
  }
  const state = active;
  const rawRecords = await harvestRecorder(token);
  const interactions: RawInteractionLog = {
    clicksInComponent: state.clicksInComponent,
    clicksElsewhere: state.clicksElsewhere,
    inputsInComponent: state.inputsInComponent,
    mutationCount: state.mutationCount,
    textChanges: state.textChanges,
    componentHtmlBefore: state.componentHtmlBefore,
    componentHtmlAfter: state.component ? state.component.outerHTML : null,
  };
  const componentFound = state.component !== null;
  endWatchSilently();
  return { rawRecords, interactions, componentFound };
}
