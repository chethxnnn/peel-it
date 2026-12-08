import type {
  Evidence,
  IntentProfile,
  RecipeResult,
} from '../shared/evidence';
import { maskStorageKey } from '../capture/storage-mask';
import { scrubTokenLike } from '../capture/redact';
import templateRaw from './magic-md-template.md?raw';

/**
 * The template engine (Step 3): Evidence object in, Magic MD out.
 *
 * The static instruction text comes VERBATIM from the template as
 * data (magic-md-template.md, a synced copy of the canonical format
 * file). This module only replaces the template's {{...}} slot blocks
 * with content generated from the Evidence, and computes the file
 * name. It is a pure function: same Evidence, same MD, byte for byte.
 *
 * Honesty contract (from the format itself): a value the Evidence
 * does not hold is rendered as an explicit honest line ("Not
 * captured", "none recorded"), never as a plausible fabrication. An
 * unknown slot in the template is a hard error, not a silent pass:
 * it means the template and this engine have drifted apart, and the
 * golden tests exist to catch exactly that.
 */

export interface GeneratedMagicMd {
  markdown: string;
  fileName: string;
}

// -- Section 1.2 profile data ( mirrors the template table ) ----------

interface ProfileSpec {
  trigger: string;
  weightToward: string;
  weightDown: string;
}

const PROFILE_SPECS: Record<IntentProfile, ProfileSpec> = {
  DEFAULT: {
    trigger: 'no note',
    weightToward: 'everything evenly',
    weightDown: 'nothing in particular',
  },
  FUNCTIONALITY: {
    trigger: '"how does it work", logic, behaviour',
    weightToward: 'section 2.5/2.6, REA-7 trace, Part A mechanism',
    weightDown: 'styling detail',
  },
  'UI-DESIGN': {
    trigger: 'look, style, layout, animation',
    weightToward: 'section 2.2 Visual Spec, tokens, Part B styling',
    weightDown: 'network depth',
  },
  BUILD: {
    trigger: '"build this", clone the behaviour, add to my project',
    weightToward: 'Part B + section 5.3 manifest',
    weightDown: 'Part A trims to essentials',
  },
  DEBUG: {
    trigger: 'broken, bug, why is it failing',
    weightToward: 'console/network evidence, error paths',
    weightDown: 'blueprint',
  },
  DATA: {
    trigger: 'data, API, where does X come from',
    weightToward: 'section 2.5/2.6, Table 2 fingerprints, data flow',
    weightDown: 'visuals',
  },
  LEARN: {
    trigger: 'explain, teach me, algorithm??',
    weightToward: 'Part A plain-language, REA-6 checks',
    weightDown: 'build detail',
  },
};

// -- Small formatting helpers ------------------------------------------

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** "2026-11-14 23:05:12 local time" from an ISO timestamp. */
function formatLocalTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())} local time`
  );
}

function hostnameOf(url: string): string {
  try {
    const host = new URL(url).hostname;
    return host.startsWith('www.') ? host.slice('www.'.length) : host;
  } catch {
    return 'page';
  }
}

/** DOM digest root id with every non-alphanumeric stripped, or 'region'. */
function componentSlug(evidence: Evidence): string {
  const id = evidence.domDigest.root?.id ?? null;
  if (id === null) return 'region';
  const stripped = id.replace(/[^A-Za-z0-9]/g, '');
  return stripped === '' ? 'region' : stripped;
}

/** First 4 words of the note, uppercased slug; FULL-ANALYSIS when empty. */
function questionSlug(note: string): string {
  const words = note.trim().split(/\s+/).filter((w) => w !== '').slice(0, 4);
  if (words.length === 0) return 'FULL-ANALYSIS';
  const slug = words
    .join('-')
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'FULL-ANALYSIS' : slug;
}

export function magicMdFileName(evidence: Evidence): string {
  const host = hostnameOf(evidence.captureFacts.url);
  return `${host}_${componentSlug(evidence)}_${questionSlug(evidence.note)}.md`;
}

/** Title for the capture header: component id when the digest root has one. */
function componentTitle(evidence: Evidence): string {
  const id = evidence.domDigest.root?.id ?? null;
  if (id !== null && id !== '') return id;
  const title = evidence.captureFacts.title;
  return title !== '' ? title : 'Untitled page';
}

// -- Section renderers (section 2 slots) --------------------------------

/**
 * The page URL as the MD may show it: origin + path (token-scrubbed),
 * with query KEYS listed but values withheld - a results-page URL
 * otherwise carries the user's search terms and session ids into
 * every chat the file is pasted into (found live 15 Nov 2026).
 */
export function displayPageUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    const keys = [...new Set([...parsed.searchParams.keys()])];
    const base = scrubTokenLike(`${parsed.origin}${parsed.pathname}`);
    return keys.length > 0 ? `${base} (query keys: ${keys.join(', ')})` : base;
  } catch {
    return scrubTokenLike(raw.split(/[?#]/)[0] ?? raw);
  }
}

function renderCaptureFacts(evidence: Evidence): string {
  const facts = evidence.captureFacts;
  const sel = facts.selection;
  const lines = [
    `- Page title: ${facts.title !== '' ? facts.title : 'Not captured'}`,
    `- URL: ${displayPageUrl(facts.url)}`,
    `- Captured: ${formatLocalTimestamp(facts.capturedAt)} · ISO ${facts.capturedAt}`,
    `- Page language: ${facts.language ?? 'Not declared by the page'}`,
    `- Viewport: ${facts.viewport.width} x ${facts.viewport.height} px · device pixel ratio ${facts.devicePixelRatio}`,
    `- Selection: ${sel.kind} at (${Math.round(sel.rect.x)}, ${Math.round(sel.rect.y)}), ${Math.round(sel.rect.width)} x ${Math.round(sel.rect.height)} px`,
  ];
  if (sel.kind === 'element') {
    lines.push(
      `- Element: ${sel.elementTag ?? 'unknown tag'} - ${sel.elementLabel ?? 'no label captured'}`,
    );
  }
  if (evidence.warnings.length > 0) {
    lines.push(
      `- Capture warnings (${evidence.warnings.length}): ${evidence.warnings.join(' ')}`,
    );
  }
  return lines.join('\n');
}

function renderStyleSummary(evidence: Evidence): string {
  const summary = evidence.styleSummary;
  const lines: string[] = [];
  if (summary.fonts.length > 0) {
    const fonts = summary.fonts.map(
      (f) =>
        `${f.family} (sizes ${f.sizesPx.join(', ')} px; weights ${f.weights.join(', ')}; on ${f.elementCount} element${f.elementCount === 1 ? '' : 's'})`,
    );
    lines.push(`- Fonts: ${fonts.join('; ')}`);
  } else {
    lines.push('- Fonts: none recorded');
  }
  if (summary.palette.length > 0) {
    const palette = summary.palette.map(
      (p) => `${p.color} (${p.elementCount} element${p.elementCount === 1 ? '' : 's'})`,
    );
    lines.push(`- Colour palette: ${palette.join(', ')}`);
  } else {
    lines.push('- Colour palette: none recorded');
  }
  lines.push(
    summary.spacingScalePx.length > 0
      ? `- Spacing scale (px): ${summary.spacingScalePx.join(', ')}`
      : '- Spacing scale: none recorded',
  );
  lines.push(
    summary.radii.length > 0
      ? `- Border radii: ${summary.radii.join(', ')}`
      : '- Border radii: none recorded',
  );
  lines.push(
    summary.shadows.length > 0
      ? `- Box shadows: ${summary.shadows.join('; ')}`
      : '- Box shadows: none observed',
  );
  if (summary.gradients !== undefined && summary.gradients.length > 0) {
    lines.push(`- Gradients: ${summary.gradients.join('; ')}`);
  }
  const detail = renderDesignDetail(evidence);
  if (detail !== '') lines.push('', detail);
  return lines.join('\n');
}

/**
 * Section 2.4b (v0.9.0): the design detail a faithful rebuild needs.
 * Rendered inside the style slot so the template stays unchanged.
 */
export function renderDesignDetail(evidence: Evidence): string {
  const d = evidence.designDetail;
  if (d == null) return '';
  const block = (title: string, rows: string[], empty: string): string =>
    rows.length > 0
      ? `**${title}**\n${rows.map((r) => `- ${r}`).join('\n')}`
      : `**${title}**\n- ${empty}`;
  const out: string[] = ['#### 2.4b Design detail - layout rules, states, pseudo-elements, tokens'];
  if (d.composedNote) out.push(`- ${d.composedNote}`);
  out.push(`- Stylesheets: ${d.stylesheetNote}`);
  out.push(block('Layout rules (one line per container, reading order)', d.layout, 'none recorded'));
  out.push(block('Text styles', d.typography, 'none recorded'));
  out.push(
    block(
      'Interaction states (:hover, :focus, :active ... rules that target this region)',
      d.states,
      'no state rules target these elements in the readable stylesheets',
    ),
  );
  out.push(block('Transitions', d.transitions, 'none'));
  if (d.keyframes.length > 0) {
    out.push(`**Keyframes used here**\n\`\`\`css\n${d.keyframes.join('\n\n')}\n\`\`\``);
  }
  out.push(block('Pseudo-elements (::before / ::after)', d.pseudoElements, 'none render content here'));
  out.push(block('CSS variables used by this region (resolved)', d.variables, 'none referenced by matching rules'));
  if (d.rootVariables.length > 0) {
    out.push(block('Site design tokens (custom properties on :root)', d.rootVariables, ''));
  }
  out.push(block('Font sources (@font-face)', d.fontFaces, 'no @font-face rules for these families (system or unreadable fonts)'));
  return out.join('\n\n');
}

function renderScriptInventory(evidence: Evidence): string {
  const inventory = evidence.scriptInventory;
  const lines: string[] = [];
  if (inventory.resources.length > 0) {
    lines.push(`External resources (${inventory.resources.length}):`);
    for (const resource of inventory.resources) {
      const size =
        resource.transferSizeBytes !== null
          ? `${resource.transferSizeBytes} bytes`
          : 'size not reported by resource timing';
      lines.push(`- ${scrubTokenLike(resource.url)} - ${resource.kind} - ${size}`);
    }
  } else {
    lines.push('External resources: none recorded for this page.');
  }
  if (inventory.inlineScriptCount > 0) {
    const fingerprints =
      inventory.inlineFingerprints.length > 0
        ? ` (fingerprints: ${inventory.inlineFingerprints.join('; ')})`
        : '';
    lines.push(
      `Inline scripts: ${inventory.inlineScriptCount}${fingerprints}`,
    );
  } else {
    lines.push('Inline scripts: none.');
  }
  return lines.join('\n');
}

const NETWORK_ENTRY_CAP = 30;

function renderNetworkSummary(evidence: Evidence): string {
  const summary = evidence.networkSummary;
  const lines: string[] = [];
  lines.push(
    `- Requests seen: ${summary.totalRequestsSeen} in total; the ${Math.min(NETWORK_ENTRY_CAP, summary.entries.length)} longest of ${summary.entries.length} recorded entries are listed below.`,
  );
  if (summary.dataOrigins !== undefined) {
    // v0.9.0 (gap 8): data endpoints and static hosts, separated.
    lines.push(
      summary.dataOrigins.length > 0
        ? `- Data endpoints (fetch / XHR / beacon origins): ${summary.dataOrigins.join(', ')}`
        : '- Data endpoints: no fetch or XHR calls in resource timing',
    );
    lines.push(
      (summary.assetOrigins ?? []).length > 0
        ? `- Static asset hosts (scripts, styles, images, fonts only): ${(summary.assetOrigins ?? []).join(', ')}`
        : '- Static asset hosts: none besides the page',
    );
  } else {
    lines.push(
      summary.apiOrigins.length > 0
        ? `- API origins: ${summary.apiOrigins.join(', ')}`
        : '- API origins: none extracted',
    );
  }
  const top = [...summary.entries]
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, NETWORK_ENTRY_CAP);
  for (const entry of top) {
    const size =
      entry.transferSizeBytes !== null
        ? `${entry.transferSizeBytes} bytes`
        : 'size not reported';
    lines.push(
      `- ${entry.origin}${scrubTokenLike(entry.path)} - ${entry.initiatorType} - ${entry.durationMs} ms - ${size}`,
    );
  }
  if (top.length === 0) {
    lines.push('- No resource requests were recorded during the capture window.');
  }
  // The approximation note travels verbatim from the evidence: it is
  // the honest scope statement for this whole section.
  lines.push(`- Scope note: ${summary.note}`);
  return lines.join('\n');
}

function renderStorageHints(evidence: Evidence): string {
  const hints = evidence.storageHints;
  // Keys were masked at capture time; the mask is applied again here
  // (it is idempotent) so evidence captured before the mask existed
  // is still safe in the generated file.
  const local = hints.localStorageKeys.map(maskStorageKey);
  const session = hints.sessionStorageKeys.map(maskStorageKey);
  const lines = [
    local.length > 0
      ? `- localStorage key names: ${local.join(', ')}`
      : '- localStorage key names: none',
    session.length > 0
      ? `- sessionStorage key names: ${session.join(', ')}`
      : '- sessionStorage key names: none',
    hints.detectedMarkers.length > 0
      ? `- Detected page markers: ${hints.detectedMarkers.join('; ')}`
      : '- Detected page markers: none',
  ];
  return lines.join('\n');
}

function escapeCell(text: string): string {
  return text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

function basenameOf(url: string): string {
  try {
    const parsed = new URL(url);
    const last = parsed.pathname.split('/').filter(Boolean).pop();
    return last !== undefined && last !== '' ? last : parsed.hostname;
  } catch {
    return url;
  }
}

/**
 * Amazon-style bundle packs arrive as ONE fetched file whose name is
 * a comma-joined list of the packed modules. Rows show the first
 * module plus the pack size instead of a 300-character filename.
 */
export function displayFileName(file: string): string {
  if (!file.includes(',')) return file;
  const parts = file.split(',');
  return `${parts[0]} (bundle pack, ${parts.length} files)`;
}

function renderRecipeRow(row: RecipeResult): string {
  if (row.status === 'found') {
    const file = displayFileName(row.file ?? 'unknown file');
    const excerpt = row.excerpt ?? '';
    return `| ${escapeCell(row.label)} | FOUND | in ${escapeCell(file)}: "${escapeCell(excerpt)}" |`;
  }
  const boundary = row.boundary;
  const boundaryText =
    boundary !== null
      ? `searched ${boundary.filesSearched} files, ${boundary.bytesSearched} bytes`
      : 'search boundary not recorded';
  return `| ${escapeCell(row.label)} | NOT FOUND | ${boundaryText} |`;
}

function renderRecipeResults(evidence: Evidence): string {
  const report = evidence.recipeReport;
  if (report === null) {
    return 'Not captured - the recipe pass did not run for this capture.';
  }
  const found = report.results.filter((r) => r.status === 'found');
  const notFound = report.results.filter((r) => r.status === 'not-found');
  const lines: string[] = [
    '| Recipe | Result | Evidence |',
    '| --- | --- | --- |',
    ...found.map(renderRecipeRow),
    ...notFound.map(renderRecipeRow),
    '',
    `Bundles fetched: ${report.filesFetched.length} file${report.filesFetched.length === 1 ? '' : 's'}, ${report.totalBytesSearched} bytes searched in total.`,
  ];
  if (report.failedFiles.length > 0) {
    lines.push(
      `Failed fetches: ${report.failedFiles.length} (${report.failedFiles.map((f) => `${basenameOf(f.url)}: ${f.reason}`).join('; ')}). Recipes over those files degraded to bounded negatives; a failed fetch is not proof of absence.`,
    );
  }
  lines.push(
    report.apiOrigins.length > 0
      ? `API origins extracted from bundle text: ${report.apiOrigins.join(', ')}`
      : 'API origins extracted from bundle text: none',
  );
  return lines.join('\n');
}

// -- Section 2.9 / 2.10 renderers (Deep Watch, Phase 2) ------------------

const DEEP_CALL_ROW_CAP = 40;

function renderDeepWatchCalls(evidence: Evidence): string {
  const watch = evidence.deepWatch;
  if (!watch) return 'Not run for this capture.';
  const lines: string[] = [
    `Watch window: ${watch.startedAt} to ${watch.endedAt}. Channels instrumented: ${watch.instrumentedChannels.join(', ')}. Page load covered: ${watch.coveredPageLoad ? 'yes (the watch was armed before a reload)' : 'no'}.`,
    '',
    watch.coverageNote,
    '',
    `Calls matched to this component: ${watch.totals.relevantCalls} of ${watch.totals.allCalls} observed.`,
    '',
    '| # | At (ms) | Channel | Method | URL | Status | Matched |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  const shown = watch.calls.slice(0, DEEP_CALL_ROW_CAP);
  shown.forEach((call, i) => {
    lines.push(
      `| ${i + 1} | ${call.atMs} | ${call.channel} | ${call.method} | ${call.url} | ${call.status ?? '-'} | ${call.relevant ? 'yes' : 'no'} |`,
    );
  });
  if (watch.calls.length > shown.length) {
    lines.push(
      '',
      `... and ${watch.calls.length - shown.length} further calls, listed in full in the evidence JSON.`,
    );
  }
  const detailed = watch.calls.filter((c) => c.relevant);
  if (detailed.length > 0) {
    lines.push('', 'Component-matched call details:');
    detailed.forEach((call, i) => {
      lines.push(
        `${i + 1}. ${call.method} ${call.url} - status ${call.status ?? 'unknown'}${call.durationMs !== null ? `, ${call.durationMs} ms` : ''}, via ${call.channel}.`,
      );
      if (call.requestBody !== null) lines.push(`   Request body: ${call.requestBody}`);
      if (call.responseBody !== null) lines.push(`   Response body: ${call.responseBody}`);
      if (call.stackTop !== null) lines.push(`   Called from: ${call.stackTop}`);
    });
  }
  return lines.join('\n');
}

function renderDeepWatchEvents(evidence: Evidence): string {
  const watch = evidence.deepWatch;
  if (!watch) return 'Not run for this capture.';
  const lines: string[] = [];
  if (watch.events.length > 0) {
    lines.push('| At (ms) | Event | Detail |', '| --- | --- | --- |');
    for (const event of watch.events) {
      lines.push(`| ${event.atMs} | ${event.kind} | ${event.detail} |`);
    }
    lines.push('');
  } else {
    lines.push('No runtime events (geolocation, WebSocket) were observed during the watch.', '');
  }
  const it = watch.interactions;
  lines.push(
    `Interaction: ${it.clicksInComponent} click(s) inside the component, ${it.clicksElsewhere} elsewhere; ${it.inputsInComponent} input event(s) inside the component (values never recorded); ${it.mutationCount} DOM mutation batch(es) inside the component.`,
  );
  if (it.textChanges.length > 0) {
    lines.push('', 'Visible text inside the component, as it changed:');
    for (const change of it.textChanges) {
      lines.push(`- "${change}"`);
    }
  }
  if (it.componentHtmlAfter !== null) {
    lines.push(
      '',
      `Component HTML after the watch (excerpt): ${it.componentHtmlAfter.slice(0, 400)}`,
    );
  }
  return lines.join('\n');
}

// -- The engine ----------------------------------------------------------

function stripSyncNote(template: string): string {
  // The repo copy of the template carries one leading HTML comment
  // (the sync note). It is repo bookkeeping, not format content, and
  // never appears in a generated file.
  if (!template.startsWith('<!--')) return template;
  const end = template.indexOf('-->');
  if (end === -1) return template;
  return template.slice(end + '-->'.length).replace(/^\s+/, '');
}

function slotValue(slotInner: string, evidence: Evidence): string {
  const facts = evidence.captureFacts;
  const sel = facts.selection;
  const key = slotInner;

  // Not a slot: the template's own introduction explains the slot
  // mechanism using this literal ("Text in {{DOUBLE BRACES}} was
  // filled by Peel It at capture time"). It is documentation prose
  // and stays exactly as written.
  if (key === 'DOUBLE BRACES') return '{{DOUBLE BRACES}}';
  if (key === 'PAGE_TITLE_OR_COMPONENT_NAME') return componentTitle(evidence);
  if (key.startsWith('USER_QUESTION_SHORT')) {
    return evidence.note.trim() !== '' ? shortNoteText(evidence.note) : 'FULL ANALYSIS';
  }
  if (key === 'PAGE_URL') return displayPageUrl(facts.url);
  if (key === 'CAPTURE_TIMESTAMP_LOCAL') {
    return `${formatLocalTimestamp(facts.capturedAt)} · ISO ${facts.capturedAt}`;
  }
  if (key === 'VIEWPORT_W') return String(facts.viewport.width);
  if (key === 'VIEWPORT_H') return String(facts.viewport.height);
  if (key === 'DPR') return String(facts.devicePixelRatio);
  if (key.startsWith('SELECTION_KIND')) return sel.kind;
  if (key === 'SEL_X') return String(Math.round(sel.rect.x));
  if (key === 'SEL_Y') return String(Math.round(sel.rect.y));
  if (key === 'SEL_W') return String(Math.round(sel.rect.width));
  if (key === 'SEL_H') return String(Math.round(sel.rect.height));
  if (key.startsWith('DESTINATION:')) {
    return 'This chat (default: no project was chosen at capture time)';
  }
  if (key.startsWith('RELATIONSHIP:')) return 'Not specified';
  if (key.startsWith('DESTINATION_STACK_OR_')) return 'Unknown - ask or detect';
  if (key === 'USER_NOTE_VERBATIM_OR_EMPTY') return evidence.note;
  if (key === 'ELEMENT_TAG') return sel.elementTag ?? 'none (region selection)';
  if (key === 'ELEMENT_LABEL') {
    return sel.elementLabel ?? 'none (region selection)';
  }
  if (key.startsWith('CAPTURE_FACTS')) return renderCaptureFacts(evidence);
  if (key.startsWith('VISUAL_SPEC')) {
    return evidence.visualSpec.trim() !== ''
      ? evidence.visualSpec
      : 'Not captured - the measurement pass produced no Visual Spec for this capture.';
  }
  if (key.startsWith('DOM_DIGEST')) return evidence.domDigest.rendered;
  if (key.startsWith('STYLE_SUMMARY')) return renderStyleSummary(evidence);
  if (key.startsWith('SCRIPT_INVENTORY')) return renderScriptInventory(evidence);
  if (key.startsWith('NETWORK_SUMMARY')) return renderNetworkSummary(evidence);
  if (key.startsWith('STORAGE_HINTS')) return renderStorageHints(evidence);
  if (key.startsWith('RECIPE_RESULTS_TABLE')) return renderRecipeResults(evidence);
  if (key.startsWith('DEEP_WATCH_CALLS')) return renderDeepWatchCalls(evidence);
  if (key.startsWith('DEEP_WATCH_EVENTS')) return renderDeepWatchEvents(evidence);
  if (key === 'USER_NOTE') {
    return evidence.note.trim() !== ''
      ? shortNoteText(evidence.note)
      : '(no note was typed - the DEFAULT full analysis applies)';
  }
  throw new Error(
    `Peel It template engine: unknown slot {{${slotInner.slice(0, 80)}}}. ` +
      'The template and the engine have drifted; re-sync them.',
  );
}

/**
 * The single-line form of the user's note, used everywhere the note is
 * ECHOED outside its home (the capture header and the section 4
 * restate instruction). The full verbatim note lives only in section
 * 1.1's quote. Containment rule (fuzz finding F, 14 Nov 2026): a
 * multi-line note must not be able to spill fake headers or fake
 * status lines into the document's own structure, so echoes take the
 * first line only, whitespace-collapsed and length-capped.
 */
const SHORT_NOTE_MAX_CHARS = 90;

export function shortNoteText(note: string): string {
  const firstLine = note
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== '');
  if (firstLine === undefined) return '';
  const collapsed = firstLine.replace(/\s+/g, ' ');
  return collapsed.length > SHORT_NOTE_MAX_CHARS
    ? `${collapsed.slice(0, SHORT_NOTE_MAX_CHARS - 3)}...`
    : collapsed;
}

function insertIntentProfileBlock(markdown: string, evidence: Evidence): string {
  const spec = PROFILE_SPECS[evidence.intentProfile];
  const block =
    `**Selected profile for this capture: ${evidence.intentProfile}** ` +
    `(trigger: ${spec.trigger}). Weight toward: ${spec.weightToward}. ` +
    `Weight down: ${spec.weightDown}.`;
  return markdown.replace(
    /(### 1\.2 Intent Profile[^\n]*\n)/,
    `$1\n${block}\n`,
  );
}

export function generateMagicMd(evidence: Evidence): GeneratedMagicMd {
  const template = stripSyncNote(templateRaw);
  const filled = template.replace(/\{\{([\s\S]*?)\}\}/g, (_match, inner: string) =>
    slotValue(inner.trim().replace(/\s+/g, ' '), evidence),
  );
  const markdown = insertIntentProfileBlock(filled, evidence);
  return { markdown, fileName: magicMdFileName(evidence) };
}

/**
 * v0.9.0 (gap 11): the compact form of a Magic MD for chat tools.
 * The 27 KB execution manual (section 0), the per-lane investigation
 * program (section 3) and the appendix are swapped for a short router;
 * the capture, all evidence and the answer spec stay intact.
 */
export function compactMagicMd(markdown: string): string {
  const s0 = markdown.indexOf('## §0');
  const s1 = markdown.indexOf('## §1');
  if (s0 === -1 || s1 === -1 || s1 < s0) return markdown;
  const router = [
    '## §0 · HOW TO USE THIS FILE (compact edition)',
    '',
    'You are reading evidence Peel It recorded from a live web page. Work from it, not from guesses.',
    '',
    '1. Read §1 (what the user selected and asked) and answer THAT first.',
    '2. Ground every claim in §2. Tag each claim **[observed]** (seen in §2), **[inferred]** (reasoned from §2) or **[unknown]**.',
    '3. To rebuild: reproduce §2.2 (Visual Spec) and §2.4b (layout rules, states, pseudo-elements, tokens) exactly; take data shapes from §2.8-§2.9.',
    '4. Never invent endpoints, keys or libraries that §2 does not show. Values marked withheld were redacted on purpose.',
    '5. Finish with §6: what stays unknown and how confident you are.',
    '',
    '_This is the compact edition. The full file adds the method manual and per-tool investigation lanes._',
    '',
  ].join('\n');
  let out = markdown.slice(0, s0) + router + markdown.slice(s1);
  const s3 = out.indexOf('## §3');
  const s4 = out.indexOf('## §4');
  if (s3 !== -1 && s4 > s3) out = out.slice(0, s3) + out.slice(s4);
  const app = out.indexOf('## APPENDIX');
  if (app !== -1) {
    const next = out.indexOf('\n## ', app + 5);
    out = next === -1 ? out.slice(0, app) : out.slice(0, app) + out.slice(next + 1);
  }
  return out;
}
