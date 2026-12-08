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
  interactionTimesMs: number[];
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
    'display:flex;align-items:center;gap:10px;padding:7px 7px 7px 14px;border-radius:999px;' +
    'background:rgba(22,22,24,0.86);color:rgba(255,255,255,0.86);' +
    'font:500 12.5px -apple-system,BlinkMacSystemFont,"Segoe UI Variable Text","Segoe UI",sans-serif;' +
    '-webkit-font-smoothing:antialiased;backdrop-filter:blur(20px) saturate(180%);' +
    'box-shadow:0 14px 40px rgba(0,0,0,0.3),inset 0 0 0 0.5px rgba(255,255,255,0.12);' +
    'animation:peelChipIn 480ms cubic-bezier(0.34,1.3,0.64,1) both;';
  const keyframes = document.createElement('style');
  keyframes.textContent =
    '@keyframes peelChipIn{from{opacity:0;transform:translateY(12px) scale(.96)}}' +
    '@keyframes peelLive{0%{box-shadow:0 0 0 0 rgba(255,69,58,.5)}100%{box-shadow:0 0 0 7px rgba(255,69,58,0)}}' +
    '@media (prefers-reduced-motion: reduce){*{animation:none!important}}';
  shadow.append(keyframes);
  const dot = document.createElement('span');
  dot.style.cssText =
    'width:8px;height:8px;border-radius:50%;background:#ff453a;flex:none;animation:peelLive 1.6s ease-out infinite;';
  const label = document.createElement('span');
  label.textContent = 'Deep Watch is recording this component';
  const button = document.createElement('button');
  button.textContent = 'Stop';
  button.style.cssText =
    'border:0;border-radius:999px;height:26px;padding:0 12px;background:#fff;color:#111113;' +
    'font:600 12px -apple-system,BlinkMacSystemFont,"Segoe UI Variable Text","Segoe UI",sans-serif;cursor:pointer;';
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
    interactionTimesMs: [],
    lastText: component ? visibleText(component) : '',
    componentHtmlBefore: component ? component.outerHTML : null,
    onClick: (event) => {
      const target = event.target as Node | null;
      if (component && target && component.contains(target)) {
        state.clicksInComponent += 1;
        state.interactionTimesMs.push(performance.now());
      } else {
        state.clicksElsewhere += 1;
      }
    },
    onInput: (event) => {
      const target = event.target as Node | null;
      if (component && target && component.contains(target)) {
        state.inputsInComponent += 1;
        state.interactionTimesMs.push(performance.now());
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
    // v0.7.0: the interaction half never began (Stop came before the
    // worker's begin message landed), but the page-world recorder has
    // been recording since document_start. Harvest it anyway instead
    // of throwing every recorded call away.
    const rawRecords = await harvestRecorder(token);
    return { rawRecords, interactions: null, componentFound: false };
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
    interactionTimesMs: state.interactionTimesMs,
  };
  const componentFound = state.component !== null;
  endWatchSilently();
  return { rawRecords, interactions, componentFound };
}
