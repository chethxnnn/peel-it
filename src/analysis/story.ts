import { linkCalls, type CallLink } from '../netmode/link';
import type { NetCall, NetConsole, NetInteraction, NetUiChange } from '../netmode/types';

/**
 * The plain-language story (pure, v1.0): what the user did, what the
 * site did in answer, and what broke - in sentences anyone can read.
 * Built only from linked facts; every sentence names the call numbers
 * it rests on so a developer can check it.
 */

export interface Step {
  t: number;
  /** Indices into the interactions array this step stands for. */
  indices: number[];
  /** "Clicked the "Search" button" */
  action: string;
  kind: NetInteraction['kind'];
}

const ROLE_WORD: Record<string, string> = {
  a: 'link',
  button: 'button',
  input: 'field',
  textarea: 'text box',
  select: 'menu',
  form: 'form',
  label: 'label',
  summary: 'toggle',
  li: 'item',
  img: 'image',
};

export function describeTarget(i: NetInteraction): string {
  const t = i.target;
  if (!t) return 'the page';
  const tag = (/^([a-z0-9-]+)/.exec(t.label)?.[1] ?? '').toLowerCase();
  const role = t.role ? t.role.replace(/^menuitem$/, 'menu item') : (ROLE_WORD[tag] ?? 'element');
  const text = t.text.replace(/\s+/g, ' ').trim();
  const name = text.length > 0 && text.length <= 48 ? text : '';
  if (name) return `the "${name}" ${role}`;
  const id = /#([A-Za-z][\w-]*)/.exec(t.label)?.[1];
  if (id) return `the ${role} #${id}`;
  return `a ${role} (${t.selector.slice(0, 60)})`;
}

function actionText(i: NetInteraction): string {
  const target = describeTarget(i);
  switch (i.kind) {
    case 'click':
      return `Clicked ${target}`;
    case 'input':
      return i.value === null ? `Typed in ${target}` : i.value === '<withheld>' ? `Typed a hidden value in ${target}` : `Typed "${i.value.slice(0, 60)}" in ${target}`;
    case 'change':
      return `Changed ${target}${i.value ? ` to "${i.value.slice(0, 40)}"` : ''}`;
    case 'submit':
      return `Submitted ${target}`;
    case 'key':
      return `Pressed ${i.key ?? 'a key'} in ${target}`;
    case 'navigate':
      return `The page loaded ${shortPath(i.pageUrl)}`;
    default:
      return `Acted on ${target}`;
  }
}

function shortPath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`.slice(0, 80);
  } catch {
    return url.slice(0, 80);
  }
}

/**
 * Merge what is one action into one step: a click and the submit it
 * fired, a key press and its submit; drop clicks into a text field that
 * are followed by typing in the same field.
 */
export function tidySteps(interactions: NetInteraction[]): Step[] {
  const steps: Step[] = [];
  interactions.forEach((i, idx) => {
    const prev = steps.at(-1);
    const prevI = prev ? interactions[prev.indices.at(-1) as number] : undefined;
    if (prev && prevI && i.kind === 'submit' && i.t - prevI.t <= 120 && (prevI.kind === 'click' || prevI.kind === 'key')) {
      prev.indices.push(idx);
      prev.action = `${prev.action} (submitting ${describeTarget(i)})`;
      return;
    }
    if (prev && prevI && prevI.kind === 'click' && (i.kind === 'input' || i.kind === 'change') && prevI.target?.selector === i.target?.selector) {
      prev.indices.push(idx);
      prev.action = actionText(i);
      prev.kind = i.kind;
      prev.t = i.t;
      return;
    }
    steps.push({ t: i.t, indices: [idx], action: actionText(i), kind: i.kind });
  });
  return steps;
}

export interface StoryLine {
  t: number;
  text: string;
  calls: number[];
  errors: number;
}

function callPhrase(c: NetCall): string {
  const status = c.failed !== null ? `failed: ${c.failed}` : c.status === null ? 'no answer yet' : String(c.status);
  return `${c.method} ${shortPath(c.url)} (${status})`;
}

export function buildStory(
  calls: NetCall[],
  interactions: NetInteraction[],
  ui: NetUiChange[],
  consoleRows: NetConsole[] = [],
  links: CallLink[] = linkCalls(calls, interactions, ui),
): { lines: StoryLine[]; background: string | null; steps: Step[] } {
  const steps = tidySteps(interactions);
  const stepOfInteraction = new Map<number, number>();
  steps.forEach((s, si) => s.indices.forEach((i) => stepOfInteraction.set(i, si)));
  const callsByStep = new Map<number, number[]>();
  let background = 0;
  let polling = 0;
  links.forEach((l, ci) => {
    if (l.trigger === null) {
      background += 1;
      if (/polling/.test(l.triggerReason)) polling += 1;
      return;
    }
    const si = stepOfInteraction.get(l.trigger);
    if (si === undefined) return;
    (callsByStep.get(si) ?? callsByStep.set(si, []).get(si))?.push(ci);
  });
  const errors = consoleRows.filter((c) => c.level === 'error' && !c.ignored);
  const lines: StoryLine[] = steps.map((step, si) => {
    const next = steps[si + 1]?.t ?? Infinity;
    const cis = callsByStep.get(si) ?? [];
    const parts: string[] = [`${step.action}.`];
    if (cis.length > 0) {
      const shown = cis.slice(0, 3).map((ci) => calls[ci] as NetCall);
      const ui0 = cis
        .flatMap((ci) => (links[ci] as CallLink).rendered)
        .map((r) => ui[r.ui])
        .find((u): u is NetUiChange => u !== undefined);
      const failed = shown.filter((c) => c.failed !== null || (c.status !== null && c.status >= 400));
      parts.push(
        `The site called ${shown.map((c) => `#${c.seq} ${callPhrase(c)}`).join(', ')}${cis.length > 3 ? ` and ${cis.length - 3} more` : ''}.`,
      );
      if (ui0) parts.push(`Its data appeared in ${ui0.label.slice(0, 60)}.`);
      if (failed.length > 0) parts.push(`${failed.length === 1 ? 'One call' : `${failed.length} calls`} failed.`);
    } else if (step.kind === 'click' || step.kind === 'submit' || step.kind === 'key') {
      parts.push('No network call followed.');
    }
    const errs = errors.filter((e) => e.t >= step.t && e.t < Math.min(next, step.t + 5000));
    if (errs.length > 0) parts.push(`Then ${errs.length === 1 ? 'an error' : `${errs.length} errors`} appeared: "${(errs[0] as NetConsole).text.split('\n')[0]?.slice(0, 120)}".`);
    return { t: step.t, text: parts.join(' '), calls: cis.map((ci) => (calls[ci] as NetCall).seq), errors: errs.length };
  });
  const bg =
    background > 0
      ? `Without any action from you, the page also made ${background} call${background === 1 ? '' : 's'}${polling > 0 ? ` (${polling} from repeating timers, which is polling)` : ''}: page load, lazy loading, analytics or background refresh.`
      : null;
  return { lines, background: bg, steps };
}
