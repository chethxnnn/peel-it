import { toHar, toOpenApi, toPlaywright, toPostman, toTypes } from '../analysis/exports';
import { dataUrlBytes, zip, type ZipEntry } from '../shared/zip';
import { renderDebugMd } from './render-debug';
import { renderNetworkMd, type NetBundle } from './render';

/**
 * Raw mode (v1.0): everything the recorder saw, in every format, in one
 * zip. Nothing is filtered out of session.json; masking follows the
 * session's own setting (secrets kept only if the user opted in).
 */

export function rawEntries(bundle: NetBundle): ZipEntry[] {
  const { meta, calls, interactions } = bundle;
  const shots = bundle.shots ?? [];
  const consoleRows = bundle.console ?? [];
  const entries: ZipEntry[] = [];
  const readme = [
    `# Peel It raw export - ${meta.title || meta.pageUrl}`,
    '',
    `Recorded ${meta.startedAt} to ${meta.endedAt ?? '(open)'} on ${meta.pageUrl}.`,
    `Secrets: ${meta.options.includeSecrets ? 'cookie and auth values KEPT as sent - confidential' : 'cookie and auth values withheld (names and fingerprints kept)'}.`,
    '',
    '| File | What it is |',
    '|---|---|',
    '| `network.md` | Network MD, full: story, API map, auth flow, every call whole |',
    '| `network-short.md` | The same, short: one example per endpoint, bodies capped |',
    '| `bug-report.md` | Debug report: causes, errors, failed calls, steps (meaningful when console capture was on) |',
    '| `session.json` | Every recorded fact as JSON: calls, actions, UI changes, console, marks |',
    '| `session.har` | HAR 1.2, opens in Chrome DevTools, Charles, Postman, Insomnia |',
    '| `openapi.json` | OpenAPI 3.1 of the observed API |',
    '| `api-types.ts` | TypeScript (and Zod) types of every JSON response |',
    '| `postman.json` | Postman v2.1 collection, secrets as variables |',
    '| `repro.spec.ts` | Playwright test that replays the user steps |',
    '| `screenshots/` | JPEGs taken at errors and bug marks |',
  ].join('\n');
  entries.push({ name: 'README.md', data: readme });
  entries.push({ name: 'network.md', data: renderNetworkMd(bundle) });
  entries.push({ name: 'network-short.md', data: renderNetworkMd(bundle, { length: 'short' }) });
  entries.push({ name: 'bug-report.md', data: renderDebugMd(bundle) });
  entries.push({
    name: 'session.json',
    data: JSON.stringify(
      { meta, calls, interactions, ui: bundle.ui, console: consoleRows, shots: shots.map((s) => ({ t: s.t, reason: s.reason })) },
      null,
      2,
    ),
  });
  entries.push({ name: 'session.har', data: toHar(meta, calls) });
  entries.push({ name: 'openapi.json', data: toOpenApi(meta, calls) });
  entries.push({ name: 'api-types.ts', data: toTypes(meta, calls) });
  entries.push({ name: 'postman.json', data: toPostman(meta, calls) });
  entries.push({ name: 'repro.spec.ts', data: toPlaywright(meta, interactions, meta.marks ?? []) });
  shots.forEach((s, i) => {
    try {
      entries.push({ name: `screenshots/${String(i + 1).padStart(2, '0')}.jpg`, data: dataUrlBytes(s.dataUrl) });
    } catch {
      // skip an unreadable shot
    }
  });
  return entries;
}

export function rawZip(bundle: NetBundle): Uint8Array {
  return zip(rawEntries(bundle), new Date(bundle.meta.endedAt ?? bundle.meta.startedAt));
}
