import { describe, expect, it } from 'vitest';
import {
  CAPTURING_STALE_MS,
  buildPanelView,
  formatBytes,
  formatTimeLabel,
  hostnameOf,
  isStoredJobRecord,
  recordToEntry,
  type PhaseRow,
} from '../src/sidepanel/job-view';
import type {
  CaptureJob,
  CaptureStub,
  Evidence,
  RecipeResult,
} from '../src/shared/evidence';

/**
 * The panel's derivation rules, pinned: every count the panel shows
 * is computed from the stored record, failed and partial captures
 * are labelled honestly, and a capture that never finished is
 * Interrupted rather than Writing forever.
 */

const CAPTURED_AT = new Date(2026, 10, 14, 17, 39).toISOString();
const CAPTURED_MS = new Date(CAPTURED_AT).getTime();

function recipeResults(foundCount: number, total: number): RecipeResult[] {
  return Array.from({ length: total }, (_, i) => ({
    recipeId: `recipe-${i}`,
    label: `Recipe ${i}`,
    table: 1 as const,
    status: i < foundCount ? ('found' as const) : ('not-found' as const),
    file: i < foundCount ? 'app.js' : null,
    excerpt: i < foundCount ? 'createClient(' : null,
    boundary: i < foundCount ? null : { filesSearched: 7, bytesSearched: 2802831 },
  }));
}

function makeEvidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    format: 'peel-evidence',
    formatVersion: 1,
    jobId: 'job-1',
    note: 'how does it work',
    intentProfile: 'FUNCTIONALITY',
    captureFacts: {
      url: 'https://www.amazon.in/',
      title: 'Amazon.in home',
      capturedAt: CAPTURED_AT,
      language: 'en',
      viewport: { width: 1920, height: 1080 },
      devicePixelRatio: 1,
      selection: {
        kind: 'region',
        rect: { x: 10, y: 20, width: 774, height: 49 },
        elementTag: null,
        elementLabel: null,
      },
    },
    visualSpec: 'Region: 774 x 49 px at viewport position (10, 20).',
    domDigest: {
      root: {
        tag: 'form',
        id: 'nav-search',
        classes: ['nav-searchbar'],
        text: '',
        children: [],
        truncatedChildren: 0, attrs: {}, dormant: false,
      },
      rendered: 'form#nav-search',
      elementCount: 42,
      relatedCount: 0,
    },
    styleSummary: { fonts: [], palette: [], spacingScalePx: [], radii: [], shadows: [] },
    scriptInventory: {
      resources: [
        { url: 'https://www.amazon.in/a.js', kind: 'script', transferSizeBytes: 10 },
        { url: 'https://www.amazon.in/b.css', kind: 'stylesheet', transferSizeBytes: null },
      ],
      inlineScriptCount: 3,
      inlineFingerprints: [],
    },
    networkSummary: {
      entries: [],
      totalRequestsSeen: 120,
      apiOrigins: ['https://api.example.com'],
      note: 'Approximation from resource timing.',
    },
    storageHints: {
      localStorageKeys: ['cart'],
      sessionStorageKeys: ['tab', 'csm'],
      detectedMarkers: ['__NEXT_DATA__'],
    },
    recipeReport: {
      results: recipeResults(4, 21),
      apiOrigins: ['https://api.example.com'],
      filesFetched: Array.from({ length: 7 }, (_, i) => ({
        url: `https://www.amazon.in/bundle-${i}.js`,
        file: `bundle-${i}.js`,
        bytes: 1000,
      })),
      failedFiles: [],
      totalBytesSearched: 2802831,
    },
    warnings: [],
    ...overrides,
  };
}

function makeJob(overrides: Partial<CaptureJob> = {}): CaptureJob {
  return {
    id: 'job-1',
    evidence: makeEvidence(),
    screenshotDataUrl: 'data:image/png;base64,AAAA',
    markdown: '# PEEL IT CAPTURE',
    mdFileName: 'amazon.in_navsearch_HOW-DOES-IT-WORK.md',
    ...overrides,
  };
}

function makeStub(overrides: Partial<CaptureStub> = {}): CaptureStub {
  return {
    kind: 'stub',
    id: 'job-stub-1',
    status: 'capturing',
    startedAt: CAPTURED_AT,
    url: 'https://www.amazon.in/',
    title: 'Amazon.in home',
    note: 'how does it work',
    error: null,
    ...overrides,
  };
}

function phaseFor(phases: PhaseRow[], label: string): PhaseRow {
  const row = phases.find((p) => p.label === label);
  if (row === undefined) throw new Error(`missing phase row ${label}`);
  return row;
}

describe('recordToEntry: a complete job', () => {
  const entry = recordToEntry(makeJob(), CAPTURED_MS);

  it('is Ready with an expandable entry and the MD attached', () => {
    expect(entry.state).toBe('ready');
    expect(entry.chipText).toBe('Ready');
    expect(entry.chipTone).toBe('ready');
    expect(entry.expandable).toBe(true);
    expect(entry.hasMarkdown).toBe(true);
    expect(entry.hasEvidence).toBe(true);
    expect(entry.errorLine).toBeNull();
    expect(entry.warnings).toEqual([]);
  });

  it('labels from the digest root and the host', () => {
    expect(entry.label).toBe('form#nav-search on amazon.in');
    expect(entry.notePreview).toBe('how does it work');
    expect(entry.timeLabel).toBe('17:39');
  });

  it('derives every phase count from the stored evidence', () => {
    expect(phaseFor(entry.phases, 'Screenshot').detail).toBe(
      'Captured: 774 x 49 px region',
    );
    expect(phaseFor(entry.phases, 'Measurements').detail).toBe(
      'Visual Spec written; 42 elements in the captured DOM',
    );
    expect(phaseFor(entry.phases, 'DOM digest').detail).toBe(
      'form#nav-search with 42 elements in its subtree',
    );
    expect(phaseFor(entry.phases, 'Scripts').detail).toBe(
      '2 external resources, 3 inline scripts',
    );
    expect(phaseFor(entry.phases, 'Network').detail).toBe(
      '120 requests seen, 1 API origin',
    );
    expect(phaseFor(entry.phases, 'Storage hints').detail).toBe(
      '3 key names recorded, values never read; markers: __NEXT_DATA__',
    );
    expect(phaseFor(entry.phases, 'Bundles and recipes').detail).toBe(
      '7 bundles searched (2.7 MB); 4 of 21 recipes found',
    );
    expect(phaseFor(entry.phases, 'Component file').detail).toBe(
      'amazon.in_navsearch_HOW-DOES-IT-WORK.md written',
    );
    for (const phase of entry.phases) {
      expect(phase.tone).toBe('ok');
    }
  });
});

describe('recordToEntry: a partial job', () => {
  const evidence = makeEvidence({
    visualSpec: '',
    domDigest: { root: null, rendered: '(no DOM root)', elementCount: 0, relatedCount: 0 },
    recipeReport: null,
    warnings: [
      'Screenshot failed; the capture has no image.',
      'Recipe pass failed: the service worker did not answer.',
    ],
  });
  const entry = recordToEntry(
    makeJob({ evidence, screenshotDataUrl: null, markdown: null, mdFileName: null }),
    CAPTURED_MS,
  );

  it('is labelled Partial, never Ready', () => {
    expect(entry.state).toBe('partial');
    expect(entry.chipText).toBe('Partial');
    expect(entry.chipTone).toBe('partial');
    expect(entry.hasMarkdown).toBe(false);
  });

  it('carries the warnings verbatim', () => {
    expect(entry.warnings).toEqual([
      'Screenshot failed; the capture has no image.',
      'Recipe pass failed: the service worker did not answer.',
    ]);
  });

  it('says plainly which stages did not produce data', () => {
    expect(phaseFor(entry.phases, 'Screenshot')).toEqual({
      label: 'Screenshot',
      detail: 'Not captured for this job',
      tone: 'warn',
    });
    expect(phaseFor(entry.phases, 'Measurements').detail).toBe(
      'Visual Spec is empty; 0 elements in the captured DOM',
    );
    expect(phaseFor(entry.phases, 'DOM digest').detail).toBe(
      'No DOM root could be isolated for this region',
    );
    expect(phaseFor(entry.phases, 'Bundles and recipes').detail).toBe(
      'The recipe pass did not run for this capture',
    );
    expect(phaseFor(entry.phases, 'Component file').detail).toBe(
      'Not generated; the evidence was saved without the file',
    );
  });

  it('falls back to the page title when there is no digest root', () => {
    expect(entry.label).toBe('Amazon.in home');
  });

  it('reports failed bundle fetches inside the recipes row', () => {
    const withFailures = recordToEntry(
      makeJob({
        evidence: makeEvidence({
          recipeReport: {
            results: recipeResults(1, 3),
            apiOrigins: [],
            filesFetched: [{ url: 'https://x.example/a.js', file: 'a.js', bytes: 500 }],
            failedFiles: [{ url: 'https://x.example/b.js', reason: 'HTTP 403' }],
            totalBytesSearched: 500,
          },
        }),
      }),
      CAPTURED_MS,
    );
    const row = phaseFor(withFailures.phases, 'Bundles and recipes');
    expect(row.detail).toBe(
      '1 bundle searched (500 B); 1 of 3 recipes found; 1 bundle could not be fetched',
    );
    expect(row.tone).toBe('warn');
  });
});

describe('recordToEntry: label and note derivation', () => {
  it('prefers the element label for element captures', () => {
    const evidence = makeEvidence();
    evidence.captureFacts.selection.elementLabel = 'Search button';
    const entry = recordToEntry(makeJob({ evidence }), CAPTURED_MS);
    expect(entry.label).toBe('Search button on amazon.in');
  });

  it('uses the bare tag when the digest root has no id', () => {
    const evidence = makeEvidence();
    if (evidence.domDigest.root !== null) evidence.domDigest.root.id = null;
    const entry = recordToEntry(makeJob({ evidence }), CAPTURED_MS);
    expect(entry.label).toBe('form on amazon.in');
  });

  it('has no note preview for an empty or whitespace note', () => {
    const empty = recordToEntry(
      makeJob({ evidence: makeEvidence({ note: '' }) }),
      CAPTURED_MS,
    );
    const blank = recordToEntry(
      makeJob({ evidence: makeEvidence({ note: '   ' }) }),
      CAPTURED_MS,
    );
    expect(empty.notePreview).toBeNull();
    expect(blank.notePreview).toBeNull();
  });

  it('truncates a long note to one preview line', () => {
    const long = 'x'.repeat(200);
    const entry = recordToEntry(
      makeJob({ evidence: makeEvidence({ note: long }) }),
      CAPTURED_MS,
    );
    expect(entry.notePreview).not.toBeNull();
    expect(entry.notePreview?.endsWith('…')).toBe(true);
    expect(entry.notePreview?.length).toBeLessThan(long.length);
  });
});

describe('recordToEntry: stubs', () => {
  it('a fresh capturing stub is the writing state, not history', () => {
    const entry = recordToEntry(makeStub(), CAPTURED_MS + 1000);
    expect(entry.state).toBe('capturing');
    expect(entry.chipText).toBe('Writing');
    expect(entry.expandable).toBe(false);
    expect(entry.label).toBe('Amazon.in home');
  });

  it('a stale capturing stub is Interrupted, with the reason inside', () => {
    const entry = recordToEntry(
      makeStub(),
      CAPTURED_MS + CAPTURING_STALE_MS + 1,
    );
    expect(entry.state).toBe('interrupted');
    expect(entry.chipText).toBe('Interrupted');
    expect(entry.expandable).toBe(true);
    expect(entry.phases).toHaveLength(1);
    expect(entry.phases[0]?.detail).toContain('never finished');
  });

  it('the stale threshold is two minutes, and the boundary is exact', () => {
    // A tab that closes or navigates mid-collection leaves its stub
    // in 'capturing' forever; the panel must stop calling that
    // "writing" promptly, so the threshold is short and pinned.
    expect(CAPTURING_STALE_MS).toBe(2 * 60 * 1000);
    const justInside = recordToEntry(
      makeStub(),
      CAPTURED_MS + CAPTURING_STALE_MS - 1,
    );
    expect(justInside.state).toBe('capturing');
    const justPast = recordToEntry(
      makeStub(),
      CAPTURED_MS + CAPTURING_STALE_MS + 1,
    );
    expect(justPast.state).toBe('interrupted');
    // And in the panel view, the interrupted stub is history, not
    // the writing line.
    const view = buildPanelView([makeStub()], CAPTURED_MS + CAPTURING_STALE_MS + 1);
    expect(view.writing).toBe(false);
    expect(view.entries[0]?.state).toBe('interrupted');
  });

  it('a failed stub shows its error line and still expands', () => {
    const entry = recordToEntry(
      makeStub({ status: 'failed', error: 'Session storage write failed.' }),
      CAPTURED_MS + 1000,
    );
    expect(entry.state).toBe('failed');
    expect(entry.chipText).toBe('Failed');
    expect(entry.errorLine).toBe('Session storage write failed.');
    expect(entry.expandable).toBe(true);
    expect(entry.phases[0]?.detail).toBe('Session storage write failed.');
    expect(entry.hasEvidence).toBe(false);
  });

  it('a failed stub without an error gets an honest default line', () => {
    const entry = recordToEntry(
      makeStub({ status: 'failed', error: null }),
      CAPTURED_MS,
    );
    expect(entry.errorLine).toBe(
      'The capture failed before the file was written.',
    );
  });
});

describe('buildPanelView', () => {
  it('raises the writing flag and keeps in-progress work out of history', () => {
    const view = buildPanelView([makeStub(), makeJob()], CAPTURED_MS + 500);
    expect(view.writing).toBe(true);
    expect(view.entries).toHaveLength(1);
    expect(view.entries[0]?.state).toBe('ready');
  });

  it('sorts history newest first', () => {
    const older = makeJob({ id: 'job-old' });
    const newer = makeJob({
      id: 'job-new',
      evidence: makeEvidence({
        jobId: 'job-new',
        captureFacts: {
          ...makeEvidence().captureFacts,
          capturedAt: new Date(2026, 10, 14, 18, 5).toISOString(),
        },
      }),
    });
    const view = buildPanelView([older, newer], CAPTURED_MS);
    expect(view.entries.map((e) => e.id)).toEqual(['job-new', 'job-old']);
    expect(view.writing).toBe(false);
  });

  it('is empty and calm with no records', () => {
    const view = buildPanelView([], CAPTURED_MS);
    expect(view.writing).toBe(false);
    expect(view.entries).toEqual([]);
  });
});

describe('formatters and guards', () => {
  it('strips www. from hostnames and survives bad URLs', () => {
    expect(hostnameOf('https://www.amazon.in/gp/cart')).toBe('amazon.in');
    expect(hostnameOf('https://example.com/')).toBe('example.com');
    expect(hostnameOf('not a url')).toBe('not a url');
  });

  it('formats bytes on human scales', () => {
    expect(formatBytes(500)).toBe('500 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(2802831)).toBe('2.7 MB');
  });

  it('formats local HH:MM times and tolerates bad input', () => {
    expect(formatTimeLabel(CAPTURED_AT)).toBe('17:39');
    expect(formatTimeLabel('junk')).toBe('');
  });

  it('guards stored records by shape', () => {
    expect(isStoredJobRecord(null)).toBe(false);
    expect(isStoredJobRecord('job')).toBe(false);
    expect(isStoredJobRecord({})).toBe(false);
    expect(isStoredJobRecord(makeStub())).toBe(true);
    expect(isStoredJobRecord(makeJob())).toBe(true);
  });
});
