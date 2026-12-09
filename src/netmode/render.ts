import { odataSection } from '../analysis/odata';
import { linkCalls, type CallLink } from './link';
import { parseFilter } from './filter';
import type { NetCall, NetConsole, NetInteraction, NetSessionMeta, NetShot, NetUiChange } from './types';
import { apiMapSection, consoleSection, flowSection, storySection } from '../analysis/sections';

/**
 * The Network MD (pure). One file an AI can read top to bottom:
 * session facts, a timeline of what the user did and which calls each
 * action caused, an index of every call, then every call in full -
 * headers, payload, response body, timing, initiator, the interaction
 * that triggered it and the UI that displays its data. Nothing is
 * truncated: bodies are written whole, however long.
 */

export interface NetBundle {
  meta: NetSessionMeta;
  calls: NetCall[];
  interactions: NetInteraction[];
  ui: NetUiChange[];
  /** v1.2: screen label snapshots, only for the OData field map. */
  labels?: NetUiChange[];
  console?: NetConsole[];
  shots?: NetShot[];
}

export interface RenderOptions {
  /** short: story, API map, auth flow, errors, index, one example per endpoint (default full). */
  length?: 'short' | 'full';
}

function fence(content: string, lang = ''): string {
  let ticks = '```';
  while (content.includes(ticks)) ticks += '`';
  return `${ticks}${lang}\n${content}\n${ticks}`;
}

export function fmtBytes(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function rel(t: number, start: number): string {
  return `+${((t - start) / 1000).toFixed(2)}s`;
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function shortUrl(url: string, pageUrl: string): string {
  try {
    const u = new URL(url);
    const p = new URL(pageUrl);
    const path = `${u.pathname}${u.search}`;
    return u.origin === p.origin ? path : `${u.host}${path}`;
  } catch {
    return url;
  }
}

function headerValue(headers: [string, string][], name: string): string | null {
  const hit = headers.find(([k]) => k.toLowerCase() === name);
  return hit ? hit[1] : null;
}

/** Pretty-print JSON; leave anything else exactly as it is. */
export function prettyBody(body: string, mime: string | null): { text: string; lang: string } {
  const t = body.trimStart();
  if (t.startsWith('{') || t.startsWith('[') || (mime ?? '').includes('json')) {
    try {
      return { text: JSON.stringify(JSON.parse(body), null, 2), lang: 'json' };
    } catch {
      // fall through
    }
  }
  const m = mime ?? '';
  const lang = m.includes('html')
    ? 'html'
    : m.includes('javascript')
      ? 'js'
      : m.includes('css')
        ? 'css'
        : m.includes('xml')
          ? 'xml'
          : m.includes('graphql')
            ? 'graphql'
            : '';
  return { text: body, lang };
}

function formTable(body: string): string | null {
  if (!/^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(body.trim())) return null;
  const rows = body
    .trim()
    .split('&')
    .map((pair) => {
      const [k = '', v = ''] = pair.split('=');
      const dec = (s: string): string => {
        try {
          return decodeURIComponent(s.replace(/\+/g, ' '));
        } catch {
          return s;
        }
      };
      return `| ${cell(dec(k))} | ${cell(dec(v))} |`;
    });
  return ['| Field | Value |', '|---|---|', ...rows].join('\n');
}

function queryTable(url: string): string | null {
  try {
    const u = new URL(url);
    const entries = [...u.searchParams.entries()];
    if (entries.length === 0) return null;
    return ['| Parameter | Value |', '|---|---|', ...entries.map(([k, v]) => `| ${cell(k)} | ${cell(v)} |`)].join('\n');
  } catch {
    return null;
  }
}

function headerBlock(headers: [string, string][]): string {
  if (headers.length === 0) return '_none captured_';
  return fence(headers.map(([k, v]) => `${k}: ${v}`).join('\n'), 'http');
}

function timingTable(call: NetCall): string | null {
  const t = call.timing;
  if (t === null) return call.durationMs !== null ? `- Total: ${call.durationMs.toFixed(1)} ms` : null;
  const span = (a: string, b: string): number | null => {
    const x = t[a];
    const y = t[b];
    return x !== undefined && y !== undefined && x >= 0 && y >= 0 ? y - x : null;
  };
  const rows: [string, number | null][] = [
    ['Stalled / queueing', t['dnsStart'] !== undefined && t['dnsStart'] >= 0 ? t['dnsStart'] : t['sendStart'] ?? null],
    ['DNS lookup', span('dnsStart', 'dnsEnd')],
    ['Initial connection', span('connectStart', 'connectEnd')],
    ['SSL', span('sslStart', 'sslEnd')],
    ['Request sent', span('sendStart', 'sendEnd')],
    ['Waiting for server (TTFB)', span('sendEnd', 'receiveHeadersEnd')],
    ['Content download', t['contentDownload'] ?? null],
  ];
  const lines = rows
    .filter(([, v]) => v !== null && v >= 0)
    .map(([k, v]) => `| ${k} | ${(v as number).toFixed(1)} ms |`);
  if (call.durationMs !== null) lines.push(`| **Total** | **${call.durationMs.toFixed(1)} ms** |`);
  return ['| Phase | Time |', '|---|---|', ...lines].join('\n');
}

function interactionLabel(it: NetInteraction): string {
  const verb = {
    click: 'Clicked',
    input: 'Typed in',
    change: 'Changed',
    submit: 'Submitted',
    key: 'Pressed',
    navigate: 'Page loaded',
  }[it.kind];
  if (it.kind === 'navigate') return `${verb}: ${it.pageUrl}`;
  if (it.kind === 'key') return `${verb} ${it.key ?? ''} in ${it.target?.label ?? 'the page'}`;
  const value = it.value !== null ? ` -> "${it.value}"` : '';
  return `${verb} ${it.target?.label ?? 'the page'}${value}`;
}

function callLine(call: NetCall, pageUrl: string): string {
  const status = call.failed !== null ? `FAILED (${call.failed})` : call.status !== null ? String(call.status) : 'pending';
  return `#${call.seq} ${call.method} ${status} ${shortUrl(call.url, pageUrl)}`;
}

export function renderNetworkMd(bundle: NetBundle, opts: RenderOptions = {}): string {
  const { meta, calls, interactions, ui } = bundle;
  const consoleRows = bundle.console ?? [];
  const short = opts.length === 'short';
  const start = Date.parse(meta.startedAt);
  const end = meta.endedAt !== null ? Date.parse(meta.endedAt) : Date.now();
  const links: CallLink[] = linkCalls(calls, interactions, ui);
  const filter = parseFilter(meta.options.filter);
  const totalBytes = calls.reduce((n, c) => n + (c.encodedBytes ?? 0), 0);
  let host = meta.pageUrl;
  try {
    host = new URL(meta.pageUrl).host;
  } catch {
    // keep raw
  }

  const out: string[] = [];
  out.push(`# NETWORK CAPTURE - ${meta.title || host} - ${host}`);
  out.push('');
  out.push(
    '> **For the AI reading this file.** Peel It recorded every network request this browser tab made while the user worked in the page, ' +
      'through the Chrome DevTools Protocol (the same data as the DevTools Network tab), plus every click, keystroke and form action, ' +
      'and the parts of the page whose content changed. Section 1 is the story (what the user did, which calls each action caused, ' +
      'and where the response data appeared on screen). Section 2 indexes every call. Section 3 holds every call in full: ' +
      'headers, payload, response body (complete, never truncated), timing and the code that sent it. ' +
      'Section 4 lists the UI regions that changed, with their markup. Use these facts; do not invent endpoints or fields that are not here.',
  );
  out.push('');
  out.push(
    '> Read **A** first: the plain-language story. **B** is the API map (every endpoint, its inputs and response types), **C** how credentials and ids flow between calls' +
      (consoleRows.length > 0 ? ', **D** the console errors and warnings' : '') +
      '. Claims about which action caused a call are labelled **measured** (sent while the page handled the action) or **inferred** (closest earlier action).' +
      (short ? ' This is the SHORT file: section 3 keeps one example call per endpoint with bodies capped at 3 KB; the full file has every call whole.' : ''),
  );
  out.push('');
  out.push('## 0. Session');
  out.push('');
  out.push(`- **Page:** ${meta.pageUrl}`);
  out.push(`- **Title:** ${meta.title}`);
  out.push(`- **Recorded:** ${meta.startedAt} to ${meta.endedAt ?? '(still recording)'} (${((end - start) / 1000).toFixed(1)} s)`);
  out.push(`- **Filter:** ${meta.options.filter.trim() === '' ? 'none - every request was recorded' : `\`${meta.options.filter}\` = ${filter.summary}`}`);
  out.push(`- **Scope:** ${meta.options.scope === 'api' ? 'API calls only (fetch, XHR, WebSocket, server-sent events, beacons)' : 'every request type (documents, scripts, styles, images, fonts, API calls)'}`);
  out.push(`- **Page load covered:** ${meta.options.reload ? 'yes - the page was reloaded when recording started' : 'no - recording started on the page as it was'}`);
  out.push(`- **Calls recorded:** ${calls.length} (${meta.counts.ignored} other requests did not match the filter) · ${fmtBytes(totalBytes)} transferred`);
  out.push(`- **User actions recorded:** ${interactions.filter((i) => i.kind !== 'navigate').length} · **UI changes recorded:** ${ui.length}`);
  out.push(
    `- **Secrets:** ${meta.options.includeSecrets ? 'cookie and authorization header values are INCLUDED as sent - treat this file as confidential' : 'cookie, set-cookie and authorization-style header values are withheld (names kept); everything else is verbatim'}`,
  );
  out.push('');

  // -- A-D: v1.0 analysis --------------------------------------------
  out.push('## A. What happened (plain language)');
  out.push('');
  out.push(...storySection(calls, interactions, ui, consoleRows, links, start));
  out.push('');
  out.push('## B. API map');
  out.push('');
  const map = apiMapSection(calls, meta.pageUrl, true);
  out.push(...map.lines);
  out.push('');
  out.push('## C. Auth and data flow');
  out.push('');
  out.push(...flowSection(calls));
  out.push('');
  const odata = odataSection(calls, [...ui, ...(bundle.labels ?? [])], interactions);
  if (odata !== '') out.push(odata, '');
  if (consoleRows.length > 0) {
    out.push('## D. Console, errors and browser issues');
    out.push('');
    out.push(...consoleSection(consoleRows, start, short ? 30 : 200));
    out.push('');
  }

  // -- 1. Timeline ---------------------------------------------------
  out.push('## 1. Timeline - what the user did and what it caused');
  out.push('');
  const byTrigger = new Map<number, number[]>();
  const untriggered: number[] = [];
  links.forEach((link, i) => {
    if (link.trigger !== null) {
      const list = byTrigger.get(link.trigger) ?? [];
      list.push(i);
      byTrigger.set(link.trigger, list);
    } else untriggered.push(i);
  });
  type Row = { t: number; text: string };
  const rows: Row[] = [];
  interactions.forEach((it, idx) => {
    const caused = byTrigger.get(idx) ?? [];
    const lines = [`- **${rel(it.t, start)}** ${interactionLabel(it)}`];
    if (it.target !== null && it.kind !== 'navigate') lines.push(`  - element: \`${it.target.selector}\``);
    for (const ci of caused) {
      const call = calls[ci];
      const link = links[ci];
      if (call === undefined || link === undefined) continue;
      let line = `  - caused **${callLine(call, meta.pageUrl)}** _(${link.confidence})_`;
      const firstRender = link.rendered[0];
      if (firstRender !== undefined) {
        const region = ui[firstRender.ui];
        if (region !== undefined) line += ` -> shown in \`${region.label}\``;
      }
      lines.push(line);
    }
    if (caused.length === 0 && it.kind !== 'navigate') lines.push('  - no network call followed within 3 s');
    rows.push({ t: it.t, text: lines.join('\n') });
  });
  const background = untriggered.filter((i) => {
    const c = calls[i];
    return c !== undefined;
  });
  if (background.length > 0) {
    // Group untriggered calls into one line per second to keep the story readable.
    const groups = new Map<number, number[]>();
    for (const i of background) {
      const c = calls[i];
      if (c === undefined) continue;
      const key = Math.floor((c.startedAt - start) / 1000);
      const list = groups.get(key) ?? [];
      list.push(i);
      groups.set(key, list);
    }
    for (const [, list] of groups) {
      const first = calls[list[0] ?? 0];
      if (first === undefined) continue;
      const reasons = [...new Set(list.map((i) => links[i]?.triggerReason ?? ''))].join(', ');
      const shown = list.slice(0, 6).map((i) => `#${calls[i]?.seq ?? '?'}`).join(', ');
      rows.push({
        t: first.startedAt,
        text: `- **${rel(first.startedAt, start)}** _no user action_ (${reasons}): ${list.length} call${list.length === 1 ? '' : 's'} ${shown}${list.length > 6 ? ` +${list.length - 6} more` : ''}`,
      });
    }
  }
  rows.sort((a, b) => a.t - b.t);
  out.push(rows.length > 0 ? rows.map((r) => r.text).join('\n') : '_Nothing happened while recording._');
  out.push('');

  // -- 2. Index ------------------------------------------------------
  out.push('## 2. Call index');
  out.push('');
  if (calls.length === 0) {
    out.push('_No request matched the filter while recording._');
  } else {
    out.push('| # | Time | Method | Status | Type | URL | Size | Duration | Triggered by | Data shown in |');
    out.push('|---|---|---|---|---|---|---|---|---|---|');
    calls.forEach((call, i) => {
      const link = links[i];
      const trig =
        link?.trigger !== null && link?.trigger !== undefined
          ? interactionLabel(interactions[link.trigger] as NetInteraction)
          : (link?.triggerReason ?? '');
      const shownIn = link?.rendered.map((r) => ui[r.ui]?.label ?? '').filter((s) => s !== '').join('; ') ?? '';
      out.push(
        `| [${call.seq}](#call-${call.seq}) | ${rel(call.startedAt, start)} | ${call.method} | ${call.failed !== null ? 'failed' : (call.status ?? 'pending')} | ${call.type} | ${cell(shortUrl(call.url, meta.pageUrl))} | ${fmtBytes(call.encodedBytes)} | ${call.durationMs !== null ? `${Math.round(call.durationMs)} ms` : '-'} | ${cell(trig)} | ${cell(shownIn || '-')} |`,
      );
    });
  }
  out.push('');

  // -- 3. Calls in full ---------------------------------------------
  out.push(short ? '## 3. Calls in full (one example per endpoint)' : '## 3. Calls in full');
  out.push('');
  const exampleSeqs = new Set(map.endpoints.map((e) => e.exampleSeq ?? e.seqs[0]).filter((x): x is number => x !== undefined));
  const capBody = (text: string): string => (short && text.length > 3072 ? `${text.slice(0, 3072)}\n... (${fmtBytes(text.length)} total; the full file has it whole)` : text);
  calls.forEach((call, i) => {
    const link = links[i];
    if (short && !exampleSeqs.has(call.seq) && call.failed === null && (call.status === null || call.status < 400)) return;
    out.push(`<a id="call-${call.seq}"></a>`);
    out.push(`### #${call.seq} ${call.method} ${shortUrl(call.url, meta.pageUrl)}`);
    out.push('');
    out.push('**General**');
    out.push(`- Request URL: ${call.url}`);
    out.push(`- Request method: ${call.method}`);
    out.push(
      `- Status: ${call.failed !== null ? `failed - ${call.failed}` : call.status !== null ? `${call.status} ${call.statusText}`.trim() : 'no response before recording stopped'}`,
    );
    out.push(`- Type: ${call.type}${call.mimeType ? ` · ${call.mimeType}` : ''}`);
    out.push(`- Started: ${rel(call.startedAt, start)} (${new Date(call.startedAt).toISOString()})`);
    if (call.protocol) out.push(`- Protocol: ${call.protocol}`);
    if (call.remoteAddress) out.push(`- Remote address: ${call.remoteAddress}`);
    out.push(`- Size: ${fmtBytes(call.encodedBytes)} transferred, ${fmtBytes(call.decodedBytes)} resource`);
    if (call.cache) out.push(`- Served from: ${call.cache}`);
    out.push(`- Page: ${call.pageUrl}`);
    out.push('');
    out.push('**Why it happened**');
    if (link?.trigger !== null && link?.trigger !== undefined) {
      const it = interactions[link.trigger];
      if (it !== undefined) {
        out.push(`- Triggered by: ${interactionLabel(it)} at ${rel(it.t, start)} (${call.startedAt - it.t} ms before the request) - **${link.confidence}**`);
        if (it.target !== null) {
          out.push(`- Element: \`${it.target.selector}\`${it.target.role ? ` (role ${it.target.role})` : ''}`);
          if (it.target.html !== '') out.push(fence(it.target.html, 'html'));
        }
      }
    } else {
      out.push(`- Not caused by a user action: ${link?.triggerReason ?? 'unknown'}`);
    }
    if (call.initiator !== null) {
      const ini = call.initiator;
      out.push(`- Initiator: ${ini.type}${ini.url ? ` · ${ini.url}${ini.line !== null ? `:${ini.line}` : ''}` : ''}`);
      if (ini.stack.length > 0) out.push(fence(ini.stack.join('\n'), 'text'));
    }
    if (call.frame) out.push(`- Sent from: ${call.frame}`);
    out.push('');
    if (link !== undefined && (link.rendered.length > 0 || link.changedAfter.length > 0)) {
      out.push('**Where its data appears in the UI**');
      for (const r of link.rendered) {
        const region = ui[r.ui];
        if (region === undefined) continue;
        out.push(
          `- \`${region.label}\` (\`${region.selector}\`) updated ${rel(region.t, start)} and shows ${r.matched.map((m) => `"${m.slice(0, 60)}"`).join(', ')} from this response - see UI change U${r.ui + 1} in section 4`,
        );
      }
      for (const idx of link.changedAfter) {
        const region = ui[idx];
        if (region === undefined) continue;
        out.push(`- \`${region.label}\` changed right after (timing only, no value match) - U${idx + 1}`);
      }
      out.push('');
    }
    if (call.redirects.length > 0) {
      out.push('**Redirect chain**');
      for (const r of call.redirects) out.push(`- ${r.status} ${r.url} -> ${r.location}`);
      out.push('');
    }
    const q = queryTable(call.url);
    if (q !== null) {
      out.push('**Query string parameters**');
      out.push(q);
      out.push('');
    }
    out.push('**Request headers**');
    out.push(headerBlock(call.requestHeaders));
    out.push('');
    if (call.requestBody !== null && call.requestBody !== '') {
      const ct = headerValue(call.requestHeaders, 'content-type');
      out.push(`**Request payload**${ct ? ` (${ct})` : ''} - ${fmtBytes(call.requestBody.length)}`);
      const form = formTable(call.requestBody);
      if (form !== null) out.push(form);
      const pretty = prettyBody(call.requestBody, ct);
      out.push(fence(capBody(pretty.text), pretty.lang));
      out.push('');
    }
    out.push('**Response headers**');
    out.push(headerBlock(call.responseHeaders));
    out.push('');
    if (call.responseBody !== null && !call.responseBase64) {
      const pretty = prettyBody(call.responseBody, call.mimeType);
      out.push(`**Response body** - ${fmtBytes(call.responseBody.length)}, ${short && pretty.text.length > 3072 ? 'first 3 KB' : 'complete'}`);
      out.push(fence(capBody(pretty.text), pretty.lang));
    } else if (call.responseBody !== null && call.responseBase64) {
      out.push(`**Response body** - binary (${call.mimeType ?? 'unknown type'}), base64, ${fmtBytes(Math.round((call.responseBody.length * 3) / 4))}`);
      out.push(short ? '_(binary body omitted in the short file)_' : fence(call.responseBody, 'text'));
    } else {
      out.push(`**Response body** - ${call.responseNote ?? 'none'}`);
    }
    out.push('');
    if (call.wsFrames !== undefined && call.wsFrames.length > 0) {
      out.push(`**WebSocket messages** (${call.wsFrames.length})`);
      for (const f of short ? call.wsFrames.slice(0, 20) : call.wsFrames) {
        out.push(`- ${rel(f.t, start)} ${f.dir === 'sent' ? 'SENT' : 'RECEIVED'}${f.opcode !== 1 ? ` (opcode ${f.opcode})` : ''}`);
        const pretty = prettyBody(f.data, null);
        out.push(fence(pretty.text, pretty.lang));
      }
      out.push('');
    }
    if (call.sse !== undefined && call.sse.length > 0) {
      out.push(`**Server-sent events** (${call.sse.length})`);
      for (const e of call.sse) {
        out.push(`- ${rel(e.t, start)} event \`${e.event || 'message'}\`${e.id ? ` id ${e.id}` : ''}`);
        const pretty = prettyBody(e.data, null);
        out.push(fence(pretty.text, pretty.lang));
      }
      out.push('');
    }
    const timing = timingTable(call);
    if (timing !== null) {
      out.push('**Timing**');
      out.push(timing);
      out.push('');
    }
  });

  // -- 4. UI changes -------------------------------------------------
  out.push('## 4. UI changes - the parts of the page that updated');
  out.push('');
  if (ui.length === 0) {
    out.push('_No content changes were observed._');
  } else {
    const callsFor = new Map<number, number[]>();
    links.forEach((link, ci) => {
      for (const r of link.rendered) {
        const list = callsFor.get(r.ui) ?? [];
        list.push(ci);
        callsFor.set(r.ui, list);
      }
    });
    ui.forEach((change, idx) => {
      const fed = (callsFor.get(idx) ?? []).map((ci) => `#${calls[ci]?.seq ?? '?'}`);
      out.push(`### U${idx + 1} ${rel(change.t, start)} \`${change.label}\``);
      out.push(`- Selector: \`${change.selector}\``);
      out.push(`- Data from: ${fed.length > 0 ? fed.join(', ') : 'no recorded call matched its content'}`);
      if (change.text !== '') out.push(`- Visible text: ${change.text.replace(/\s+/g, ' ').slice(0, 600)}`);
      if (change.html !== '' && !short) out.push(fence(change.html, 'html'));
      out.push('');
    });
  }

  out.push('## 5. Limits of this recording');
  out.push('');
  out.push('- Requests made before recording started are not here unless the page was reloaded at start.');
  out.push('- Service-worker-internal fetches and other tabs are not recorded; requests from same-tab iframes and workers are (marked "Sent from").');
  out.push('- Types and the API map describe only what was observed: fields, statuses and endpoints the recording never exercised are absent.');
  out.push('- "Data shown in" is matched by content: a response value that appears in a changed part of the page. Timing-only matches are labelled as such.');
  out.push('- Every text body (JSON, HTML, JS, CSS, XML, plain text) is written in full. Binary bodies (images, fonts, media, protobuf and other non-text payloads) are listed with type and size but not inlined, since base64 carries no meaning for a reader.');
  return out.join('\n');
}

export function networkMdFileName(meta: NetSessionMeta, suffix = ''): string {
  let host = 'page';
  try {
    host = new URL(meta.pageUrl).hostname.replace(/^www\./, '');
  } catch {
    // keep default
  }
  const d = new Date(meta.startedAt);
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const mode = meta.options.mode ?? 'network';
  return `peel-${mode}-${host.replace(/[^a-z0-9.-]/gi, '-')}-${stamp}${suffix}.md`;
}
