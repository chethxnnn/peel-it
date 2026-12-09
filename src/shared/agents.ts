import type { Agent } from './settings';

/**
 * One-click agent install (v1.0). The Settings page asks for a project
 * folder (File System Access API) and writes the files each coding agent
 * reads, so an agent knows what a Peel It file is and how to act on it.
 * The latest Design System scan, when there is one, goes in too.
 */

export const AGENT_LABEL: Record<Agent, string> = {
  claude: 'Claude Code',
  cursor: 'Cursor',
  codex: 'Codex / AGENTS.md',
  windsurf: 'Windsurf',
  copilot: 'GitHub Copilot',
  chat: 'Chat apps (copy and paste)',
};

export const PEEL_GUIDE = `Peel It files are evidence captured from a live website by the Peel It Chrome extension. Treat them as measured facts, not guesses.

- **Magic MD** (\`peel-*.md\` from Peel mode): one component. It holds a DOM digest, a Visual Spec with exact measured values, styles, scripts and the network calls behind it. To rebuild: match the Visual Spec values exactly and use the DOM digest for structure. Say when you deviate.
- **Lesson MD** (Learn mode): the same evidence, framed as a lesson. Explain concepts in order and keep exercises small.
- **Network MD** (\`peel-network-*.md\`): a recording of what the page did. Section A is a plain-language story; B is the API map (endpoints, params, response shapes); C is the auth and data flow. Secrets show as \`<withheld #abc123>\`: the same fingerprint means the same value. Never invent the masked value.
- **Bug report** (\`peel-bug-report-*.md\` from Debug mode): start at the Verdict and Likely causes. Causes marked **measured** are proven by the evidence; **likely** and **possible** need checking. Use the repro steps and the Playwright test in the evidence zip to confirm the fix.
- **Master File** (Combined mode): UI and network in one file, with each call tied to the element that caused it.
- **DESIGN.md** (Design mode): the site's tokens in the Google DESIGN.md format. Use the tokens, never raw values.
- **Raw zip**: everything unfiltered (HAR, OpenAPI, types, Postman, JSON, screenshots).

When a file says a value is unknown or was not observed, keep it unknown. Ask for a new capture instead of filling gaps.`;

export function skillMd(): string {
  return `---
name: peel-it
description: Read and act on Peel It captures (Magic MD, Network MD, bug reports, DESIGN.md, raw zips) recorded from live websites. Use when the user shares a peel-*.md file, a bug report from Peel It, or asks to rebuild, debug or clone something they peeled.
---

# Peel It

${PEEL_GUIDE}

## Where files are

Peel It saves to the user's Downloads folder under \`Peel It/<site>/\` by default. Captures copied into this project live in \`peel/\`.
`;
}

export interface InstallFile {
  path: string;
  content: string;
  /** Append to an existing file instead of replacing it. */
  append?: boolean;
}

const BLOCK_START = '<!-- peel-it:start -->';
const BLOCK_END = '<!-- peel-it:end -->';

export function guideBlock(): string {
  return `${BLOCK_START}\n## Peel It captures\n\n${PEEL_GUIDE}\n${BLOCK_END}\n`;
}

/** Replace an earlier Peel It block or append a new one (pure). */
export function mergeBlock(existing: string, block: string): string {
  const a = existing.indexOf(BLOCK_START);
  const b = existing.indexOf(BLOCK_END);
  if (a >= 0 && b > a) return existing.slice(0, a) + block.trimEnd() + existing.slice(b + BLOCK_END.length);
  return `${existing.trimEnd()}${existing.trim() ? '\n\n' : ''}${block}`;
}

export function installPlan(agent: Agent, design: { name: string; text?: string }[] = []): InstallFile[] {
  const files: InstallFile[] = [];
  if (agent === 'claude') files.push({ path: '.claude/skills/peel-it/SKILL.md', content: skillMd() });
  if (agent === 'cursor')
    files.push({
      path: '.cursor/rules/peel-it.mdc',
      content: `---\ndescription: How to read Peel It captures (peel-*.md, bug reports, DESIGN.md)\nglobs: peel/**\nalwaysApply: false\n---\n\n${PEEL_GUIDE}\n`,
    });
  if (agent === 'codex') files.push({ path: 'AGENTS.md', content: guideBlock(), append: true });
  if (agent === 'windsurf') files.push({ path: '.windsurf/rules/peel-it.md', content: `# Peel It captures\n\n${PEEL_GUIDE}\n` });
  if (agent === 'copilot') files.push({ path: '.github/copilot-instructions.md', content: guideBlock(), append: true });
  files.push({ path: 'peel/README.md', content: `# peel/\n\nDrop Peel It captures here so your coding agent can read them.\n\n${PEEL_GUIDE}\n` });
  for (const f of design) {
    if (f.text === undefined) continue;
    if (f.name === 'DESIGN.md') files.push({ path: 'DESIGN.md', content: f.text });
    else if (f.name === 'SKILL.md' && agent === 'claude') files.push({ path: '.claude/skills/design-system/SKILL.md', content: f.text });
    else files.push({ path: `design/${f.name}`, content: f.text });
  }
  return files;
}

interface DirHandle {
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<{
    getFile(): Promise<File>;
    createWritable(): Promise<{ write(d: string): Promise<void>; close(): Promise<void> }>;
  }>;
}

/** Write an install plan into a folder the user picked. */
export async function writePlan(root: DirHandle, plan: InstallFile[]): Promise<string[]> {
  const written: string[] = [];
  for (const f of plan) {
    const parts = f.path.split('/');
    const name = parts.pop() as string;
    let dir = root;
    for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
    const fh = await dir.getFileHandle(name, { create: true });
    let content = f.content;
    if (f.append) {
      const before = await (await fh.getFile()).text().catch(() => '');
      content = mergeBlock(before, f.content);
    }
    const w = await fh.createWritable();
    await w.write(content);
    await w.close();
    written.push(f.path);
  }
  return written;
}

export async function pickAndInstall(agent: Agent, design: { name: string; text?: string }[] = []): Promise<string[] | null> {
  const picker = (window as unknown as { showDirectoryPicker?: (o: unknown) => Promise<DirHandle> }).showDirectoryPicker;
  if (!picker) throw new Error('This browser cannot write to folders. Use Chrome 86 or newer.');
  let root: DirHandle;
  try {
    root = await picker({ id: 'peel-project', mode: 'readwrite' });
  } catch {
    return null; // cancelled
  }
  return writePlan(root, installPlan(agent, design));
}
