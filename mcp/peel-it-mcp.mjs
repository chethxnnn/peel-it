#!/usr/bin/env node
/**
 * Peel It MCP server (v1.0). Zero dependencies: Node 18+ only.
 *
 * Lets Claude Code, Cursor, Codex and any MCP client list, search and
 * read the files Peel It saved (Magic MDs, Network MDs, bug reports,
 * Master Files, DESIGN.md, lessons) without copy and paste.
 *
 * It reads one folder: PEEL_IT_DIR, or ~/Downloads/Peel It by default.
 * It never writes, never touches the network and never leaves that folder.
 *
 * Config (Claude Code: `claude mcp add peel-it -- node /path/to/peel-it-mcp.mjs`):
 *   { "mcpServers": { "peel-it": { "command": "node", "args": ["/path/to/peel-it-mcp.mjs"] } } }
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const ROOT = path.resolve(process.env.PEEL_IT_DIR || path.join(os.homedir(), 'Downloads', 'Peel It'));
const VERSION = '1.0.0';
const TEXT = /\.(md|json|ts|js|css|har|txt)$/i;

function kindOf(name) {
  if (/DESIGN\.md$/i.test(name)) return 'design-system';
  if (/SKILL\.md$/i.test(name)) return 'skill';
  if (/^peel-master-/.test(name)) return 'master-file';
  if (/^peel-bug-report-/.test(name)) return 'bug-report';
  if (/^peel-lesson-/.test(name)) return 'lesson';
  if (/^peel-(network|raw)-/.test(name)) return 'network';
  if (/-diff\.md$/.test(name)) return 'session-diff';
  if (/\.har$/.test(name)) return 'har';
  if (/openapi\.json$/.test(name)) return 'openapi';
  if (/\.md$/.test(name)) return 'magic-md';
  return 'file';
}

/** Every file under ROOT (depth 4), newest first. */
function scan() {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile()) {
        const st = fs.statSync(full);
        out.push({ path: path.relative(ROOT, full).split(path.sep).join('/'), name: e.name, kind: kindOf(e.name), bytes: st.size, modified: st.mtime.toISOString(), site: path.relative(ROOT, full).split(path.sep)[0] });
      }
    }
  };
  walk(ROOT, 0);
  return out.sort((a, b) => b.modified.localeCompare(a.modified));
}

/** Resolve a relative path and refuse anything outside ROOT. */
function safe(rel) {
  const full = path.resolve(ROOT, String(rel ?? ''));
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) throw new Error('Path is outside the Peel It folder.');
  return full;
}

function readText(rel, maxChars) {
  const full = safe(rel);
  if (!TEXT.test(full)) throw new Error('Only text files (md, json, ts, js, css, har, txt) can be read. Zips and images are listed but not read.');
  const text = fs.readFileSync(full, 'utf8');
  return maxChars && text.length > maxChars ? `${text.slice(0, maxChars)}\n\n[… cut at ${maxChars} of ${text.length} characters; pass a larger max_chars or use section]` : text;
}

/** One markdown section by heading text (case-insensitive substring). */
function section(text, heading) {
  const lines = text.split('\n');
  const q = heading.toLowerCase();
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && l.toLowerCase().includes(q));
  if (start < 0) return null;
  const level = /^(#+)/.exec(lines[start])[1].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#+)\s/.exec(lines[i]);
    if (m && m[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

const TOOLS = [
  {
    name: 'list_captures',
    description: 'List Peel It files (newest first): Magic MDs, Network MDs, bug reports, Master Files, DESIGN.md, lessons, HAR, OpenAPI. Filter by site or kind.',
    inputSchema: { type: 'object', properties: { site: { type: 'string', description: 'Folder / host, e.g. github.com' }, kind: { type: 'string', enum: ['magic-md', 'network', 'bug-report', 'master-file', 'design-system', 'skill', 'lesson', 'session-diff', 'har', 'openapi', 'file'] }, limit: { type: 'number' } } },
  },
  {
    name: 'read_capture',
    description: 'Read a Peel It file by the path list_captures returned. Optionally only one section (by heading text, e.g. "Likely causes" or "API map").',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, section: { type: 'string' }, max_chars: { type: 'number' } }, required: ['path'] },
  },
  {
    name: 'search_captures',
    description: 'Full-text search across every Peel It text file. Returns matching lines with file paths.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] },
  },
  {
    name: 'latest_capture',
    description: 'The newest Peel It file the user sent to you (any kind: component file, full report, bug report, DESIGN.md, lesson). Start here when the user says "read my latest Peel It capture" or "I just sent you something".',
    inputSchema: { type: 'object', properties: { site: { type: 'string' }, max_chars: { type: 'number' } } },
  },
  {
    name: 'latest_bug_report',
    description: 'The newest Peel It bug report (or Master File): verdict, likely causes, steps to reproduce. Start here when the user says "fix the bug I just recorded".',
    inputSchema: { type: 'object', properties: { site: { type: 'string' } } },
  },
];

function call(name, args = {}) {
  if (name === 'list_captures') {
    let files = scan();
    if (args.site) files = files.filter((f) => f.site.toLowerCase().includes(String(args.site).toLowerCase()));
    if (args.kind) files = files.filter((f) => f.kind === args.kind);
    files = files.slice(0, Number(args.limit) || 50);
    if (files.length === 0) return `No Peel It files found in ${ROOT}. Capture something with the extension first, or set PEEL_IT_DIR.`;
    return files.map((f) => `${f.modified.slice(0, 16).replace('T', ' ')}  ${f.kind.padEnd(13)} ${f.path}  (${Math.round(f.bytes / 1024)} KB)`).join('\n');
  }
  if (name === 'read_capture') {
    const text = readText(args.path, args.section ? undefined : Number(args.max_chars) || 120000);
    if (args.section) return section(text, String(args.section)) ?? `No heading containing "${args.section}" in ${args.path}.`;
    return text;
  }
  if (name === 'search_captures') {
    const q = String(args.query ?? '').toLowerCase();
    if (!q) throw new Error('query is required');
    const hits = [];
    for (const f of scan()) {
      if (!TEXT.test(f.name) || f.bytes > 20_000_000) continue;
      const lines = fs.readFileSync(safe(f.path), 'utf8').split('\n');
      lines.forEach((l, i) => {
        if (hits.length < (Number(args.limit) || 60) && l.toLowerCase().includes(q)) hits.push(`${f.path}:${i + 1}: ${l.trim().slice(0, 200)}`);
      });
    }
    return hits.length ? hits.join('\n') : `No match for "${args.query}".`;
  }
  if (name === 'latest_capture') {
    const f = scan().find((x) => /\.md$/i.test(x.name) && (!args.site || x.site.includes(args.site)));
    if (!f) return `No Peel It file yet in ${ROOT}. In the side panel, open a result and press "Send to agent".`;
    return `File: ${f.path} (${f.kind}, ${f.modified})\n\n${readText(f.path, Number(args.max_chars) || 120000)}`;
  }
  if (name === 'latest_bug_report') {
    const f = scan().find((x) => (x.kind === 'bug-report' || x.kind === 'master-file') && (!args.site || x.site.includes(args.site)));
    if (!f) return 'No bug report yet. Record one with Peel It Debug mode (Alt+Shift+D).';
    const text = readText(f.path);
    const parts = ['Verdict', 'Steps to reproduce', 'Likely causes', 'For the agent'].map((h) => section(text, h)).filter(Boolean);
    return `File: ${f.path}\n\n${parts.join('\n\n') || text.slice(0, 20000)}`;
  }
  throw new Error(`Unknown tool ${name}`);
}

function resources() {
  return scan()
    .filter((f) => TEXT.test(f.name))
    .slice(0, 200)
    .map((f) => ({ uri: `peel://${encodeURI(f.path)}`, name: f.path, description: `${f.kind} · ${f.modified}`, mimeType: f.name.endsWith('.md') ? 'text/markdown' : 'text/plain' }));
}

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}
function fail(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

export function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'peel-it', version: VERSION }, instructions: `Peel It captures live in ${ROOT}. When the user says they sent you something, call latest_capture. Otherwise use list_captures, then read_capture. For bugs, start with latest_bug_report.` };
  }
  if (method === 'tools/list') return { tools: TOOLS };
  if (method === 'tools/call') {
    try {
      return { content: [{ type: 'text', text: call(params?.name, params?.arguments ?? {}) }] };
    } catch (e) {
      return { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true };
    }
  }
  if (method === 'resources/list') return { resources: resources() };
  if (method === 'resources/read') {
    const rel = decodeURI(String(params?.uri ?? '').replace(/^peel:\/\//, ''));
    return { contents: [{ uri: params.uri, mimeType: 'text/markdown', text: readText(rel) }] };
  }
  if (method === 'ping') return {};
  if (id === undefined) return undefined; // notification
  throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return fail(null, -32700, 'Parse error');
    }
    try {
      const result = handle(msg);
      if (msg.id !== undefined && result !== undefined) respond(msg.id, result);
    } catch (e) {
      if (msg.id !== undefined) fail(msg.id, e.code ?? -32603, e.message);
    }
  });
}
