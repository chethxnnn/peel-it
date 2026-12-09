import { findCauses } from '../analysis/causes';
import { toCurl } from '../analysis/exports';
import { apiMapSection, causesSection, consoleSection, fenced, flowSection, relTime, storySection } from '../analysis/sections';
import { buildStory } from '../analysis/story';
import { linkCalls } from './link';
import { fmtBytes, prettyBody, renderNetworkMd, type NetBundle } from './render';
import type { NetCall, NetConsole } from './types';

/**
 * The Bug Report MD (pure, v1.0): what a coding agent needs to find and
 * fix a bug the user just hit, in the order it should read it.
 *
 *   verdict -> steps to reproduce -> error timeline -> failed calls ->
 *   likely causes (ranked, with evidence and how to confirm) ->
 *   environment -> instructions for the agent -> unknowns
 */

function path(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

function frameworkHints(calls: NetCall[], rows: NetConsole[]): string[] {
  const hints = new Set<string>();
  const text = rows.map((r) => `${r.text} ${r.stack.join(' ')} ${r.url ?? ''}`).join('\n');
  const urls = calls.map((c) => c.url).join('\n');
  if (/react-dom|__REACT_DEVTOOLS|react\.development|Warning: Each child in a list/i.test(text + urls)) hints.add('React');
  if (/_next\/static|next\/dist|__NEXT_DATA__/i.test(text + urls)) hints.add('Next.js');
  if (/vue(\.runtime)?(\.esm)?(\.prod)?\.js|\[Vue warn\]/i.test(text + urls)) hints.add('Vue');
  if (/\/@vite\/client|vite\/dist/i.test(urls)) hints.add('Vite dev server');
  if (/zone\.js|@angular|NG0\d{3}/i.test(text + urls)) hints.add('Angular');
  if (/svelte/i.test(text + urls)) hints.add('Svelte');
  if (/webpack-internal|webpack\/runtime/i.test(text + urls)) hints.add('webpack');
  return [...hints];
}

export function renderDebugMd(bundle: NetBundle): string {
  const { meta, calls, interactions, ui } = bundle;
  const rows = bundle.console ?? [];
  const shots = bundle.shots ?? [];
  const marks = meta.marks ?? [];
  const start = Date.parse(meta.startedAt);
  const end = meta.endedAt !== null ? Date.parse(meta.endedAt) : Date.now();
  const links = linkCalls(calls, interactions, ui);
  const causes = findCauses(calls, rows, marks);
  const errors = rows.filter((r) => !r.ignored && r.level === 'error');
  const warnings = rows.filter((r) => !r.ignored && r.level === 'warning');
  const failed = calls.filter((c) => c.failed !== null || (c.status !== null && c.status >= 400));
  const story = buildStory(calls, interactions, ui, rows, links);
  let host = meta.pageUrl;
  try {
    host = new URL(meta.pageUrl).host;
  } catch {
    // keep
  }
  const out: string[] = [];
  out.push(`# BUG REPORT - ${meta.title || host}`);
  out.push('');
  out.push(
    '> **For the AI agent reading this.** Peel It recorded a real session in the browser: every step the user took, every network call (with bodies), ' +
      'every console error, uncaught exception and browser issue, and a screenshot at each error. Every statement below is tagged: **measured** ' +
      '(read directly from the browser), **likely** (two recorded facts line up), **possible** (a pattern worth checking). Do not treat a ' +
      'possible cause as fact; confirm it in the code first. Absence of an error here means none was recorded in this window, not that none exists.',
  );
  out.push('');

  // -- Verdict ----------------------------------------------------------
  out.push('## 1. Verdict');
  out.push('');
  const top = causes[0];
  if (top) {
    out.push(`**Most likely cause (${top.confidence}):** ${top.title}.`);
    out.push('');
    for (const e of top.evidence.slice(0, 4)) out.push(`- ${e}`);
  } else {
    out.push('No error, failed call or known warning pattern was recorded in this session.');
  }
  out.push('');
  out.push(
    `Recorded ${((end - start) / 1000).toFixed(1)} s: ${story.steps.length} step${story.steps.length === 1 ? '' : 's'}, ${calls.length} calls (${failed.length} failed), ${errors.length} error${errors.length === 1 ? '' : 's'}, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}${marks.length > 0 ? `, ${marks.length} bug mark${marks.length === 1 ? '' : 's'}` : ''}.`,
  );
  out.push('');

  // -- Steps ------------------------------------------------------------
  out.push('## 2. Steps to reproduce');
  out.push('');
  out.push(`1. Open ${meta.pageUrl}${meta.options.reload ? ' (fresh load)' : ''}`);
  const events = [
    // The first page load is step 1 already.
    ...story.steps.filter((s, i) => !(i === 0 && s.kind === 'navigate')).map((s) => ({ t: s.t, text: s.action })),
    ...marks.map((m) => ({ t: m.t, text: `**BUG MARKED HERE**${m.note ? `: "${m.note}"` : ''}` })),
  ].sort((a, b) => a.t - b.t);
  events.forEach((e, i) => out.push(`${i + 2}. ${e.text} _(${relTime(e.t, start)})_`));
  out.push('');
  out.push('A Playwright test that replays these steps is in the evidence zip that downloads with this report (`repro.spec.ts`).');
  out.push('');

  // -- What happened ----------------------------------------------------
  out.push('## 3. What happened, step by step');
  out.push('');
  out.push(...storySection(calls, interactions, ui, rows, links, start));
  out.push('');

  // -- Likely causes ------------------------------------------------------
  out.push('## 4. Likely causes, ranked');
  out.push('');
  out.push(...causesSection(causes));

  // -- Errors -----------------------------------------------------------
  out.push('## 5. Console errors, exceptions and browser issues');
  out.push('');
  out.push(...consoleSection(rows, start, 100));
  out.push('');

  // -- Failed calls -----------------------------------------------------
  out.push('## 6. Failed calls in full');
  out.push('');
  if (failed.length === 0) out.push('_Every recorded call succeeded (status below 400)._');
  for (const c of failed.slice(0, 25)) {
    out.push(`### #${c.seq} ${c.method} ${path(c.url)} -> ${c.failed ?? c.status}`);
    const li = links[calls.indexOf(c)];
    if (li && li.trigger !== null) {
      const it = interactions[li.trigger];
      if (it) out.push(`- Caused by: ${it.kind} on \`${it.target?.selector ?? 'page'}\` at ${relTime(it.t, start)} (${li.confidence})`);
    } else if (li) out.push(`- Cause: ${li.triggerReason}`);
    if (c.initiator?.stack.length) {
      out.push('- Sent by:');
      out.push(fenced(c.initiator.stack.slice(0, 8).join('\n'), 'text'));
    }
    if (c.requestBody) {
      out.push(`- Request body (${fmtBytes(c.requestBody.length)}):`);
      const p = prettyBody(c.requestBody.slice(0, 6000), null);
      out.push(fenced(p.text, p.lang));
    }
    if (c.responseBody) {
      out.push(`- Response body (${fmtBytes(c.responseBody.length)}):`);
      const p = prettyBody(c.responseBody.slice(0, 6000), c.mimeType);
      out.push(fenced(p.text, p.lang));
    } else if (c.responseNote) out.push(`- Response: ${c.responseNote}`);
    out.push('- Replay:');
    out.push(fenced(toCurl(c), 'bash'));
    out.push('');
  }

  // -- Screenshots --------------------------------------------------------
  if (shots.length > 0) {
    out.push('## 7. Screenshots');
    out.push('');
    out.push('Taken automatically at each error and bug mark; the image files are in the evidence zip (`screenshots/`).');
    out.push('');
    shots.forEach((s, i) => out.push(`- \`screenshots/${String(i + 1).padStart(2, '0')}.jpg\` at ${relTime(s.t, start)}: ${s.reason}`));
    out.push('');
  }

  // -- Environment -----------------------------------------------------
  out.push('## 8. Environment');
  out.push('');
  out.push(`- URL: ${meta.pageUrl}`);
  out.push(`- Recorded: ${meta.startedAt} to ${meta.endedAt ?? 'still recording'}`);
  if (typeof navigator !== 'undefined') out.push(`- Browser: ${navigator.userAgent}`);
  const fw = frameworkHints(calls, rows);
  if (fw.length > 0) out.push(`- Stack hints (from script URLs and messages): ${fw.join(', ')}`);
  const isLocal = /^(localhost|127\.|0\.0\.0\.0|\[::1\])|\.(test|local|localhost)$/.test(host.split(':')[0] ?? '');
  out.push(`- Environment: ${isLocal ? 'local development server' : 'deployed site'}`);
  out.push('');

  // -- API context -------------------------------------------------------
  out.push('## 9. API context');
  out.push('');
  out.push(...apiMapSection(calls, meta.pageUrl, false).lines);
  out.push('');
  out.push(...flowSection(calls));
  out.push('');

  // -- Agent instructions -----------------------------------------------
  out.push('## 10. For the agent: how to work this bug');
  out.push('');
  out.push('1. Read section 1 and the top cause in section 4. Treat "possible" causes as hypotheses.');
  out.push('2. Open the files named in the stack frames (section 5 and the failed calls in section 6). Minified frames point at bundles; map them to source with the project source maps or by searching for the function names.');
  out.push('3. Confirm the cause with the "How to confirm" step before changing code.');
  out.push('4. Make the smallest fix. Do not change unrelated code.');
  out.push('5. Add a test that replays steps 2 onward (see `repro.spec.ts` in the evidence zip) and fails before the fix.');
  out.push('6. Report what you found, the fix, and anything in section 11 you could not rule out.');
  out.push('');

  // -- Unknowns ------------------------------------------------------------
  out.push('## 11. Unknowns');
  out.push('');
  out.push('- Server-side logs are not part of this recording; a 5xx shows what the browser saw, not why the server failed.');
  out.push('- Calls made before recording started are missing unless the page was reloaded at start.');
  if (!rows.some((r) => r.level === 'log')) out.push('- Plain console.log output was not kept (Settings > Debug > console levels).');
  if (marks.length === 0) out.push('- The user did not press "Mark bug", so the exact moment of the bug is not pinned.');
  out.push('');
  out.push('---');
  out.push('');
  out.push('<details><summary>Full network appendix (every call, as in the Network file)</summary>');
  out.push('');
  out.push(renderNetworkMd(bundle, { length: 'short' }).replace(/^# .*\n/, ''));
  out.push('');
  out.push('</details>');
  return out.join('\n');
}
