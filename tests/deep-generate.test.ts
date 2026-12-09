import { describe, expect, it } from 'vitest';
import { generateMagicMd } from '../src/generate/generate';
import type { DeepWatch, Evidence } from '../src/shared/evidence';

// Minimal evidence: the deep renderers under test read only deepWatch,
// but the engine requires the whole object, so start from a shallow
// structural shell cast through unknown.
function shellEvidence(deepWatch: DeepWatch | null): Evidence {
  const base = {
    format: 'peel-evidence',
    formatVersion: 1,
    jobId: 'job-deep-1',
    note: 'how is the location fetched',
    intentProfile: 'DATA',
    captureFacts: {
      url: 'https://www.amazon.in/',
      title: 'Amazon.in',
      capturedAt: '2026-11-15T00:20:00.000Z',
      language: 'en',
      viewport: { width: 1536, height: 730 },
      devicePixelRatio: 1.25,
      selection: {
        kind: 'region',
        rect: { x: 10, y: 10, width: 200, height: 40 },
        elementTag: null,
        elementLabel: null,
      },
    },
    visualSpec: 'spec',
    domDigest: { root: null, rendered: '(none)', elementCount: 0 },
    styleSummary: { fonts: [], palette: [], spacingScalePx: [], radii: [], shadows: [] },
    scriptInventory: { resources: [], inlineScriptCount: 0, inlineFingerprints: [] },
    networkSummary: { entries: [], totalRequestsSeen: 0, apiOrigins: [], note: 'note' },
    storageHints: { localStorageKeys: [], sessionStorageKeys: [], detectedMarkers: [] },
    recipeReport: null,
    warnings: [],
    deepWatch,
  };
  return base as unknown as Evidence;
}

const watch: DeepWatch = {
  startedAt: '2026-11-15T00:21:00.000Z',
  endedAt: '2026-11-15T00:21:40.000Z',
  instrumentedChannels: ['fetch', 'xhr', 'websocket', 'geolocation', 'webrequest'],
  coveredPageLoad: true,
  coverageNote: 'Coverage note text.',
  calls: [
    {
      channel: 'fetch',
      method: 'GET',
      url: 'https://addresssuggest-eu.amazon.com/suggest',
      status: 200,
      durationMs: 87,
      requestBody: null,
      responseBody: '{"suggestions":["Bengaluru"]}',
      stackTop: 'fetchLocation (https://www.amazon.in/assets/ingress.js:1:42)',
      atMs: 1500,
      relevant: true,
    },
  ],
  events: [
    {
      kind: 'geolocation',
      detail: 'The page called navigator.geolocation.getCurrentPosition (the call is recorded; coordinates are never recorded).',
      atMs: 900,
    },
  ],
  interactions: {
    clicksInComponent: 1,
    clicksElsewhere: 0,
    inputsInComponent: 2,
    textChanges: ['Update location'],
    mutationCount: 4,
    componentHtmlBefore: '<div id="glow">before</div>',
    componentHtmlAfter: '<div id="glow">after</div>',
  },
  totals: { allCalls: 1, relevantCalls: 1 },
};

describe('deep watch rendering', () => {
  it('renders sections 2.9 and 2.10 with the watch evidence', () => {
    const { markdown } = generateMagicMd(shellEvidence(watch));
    expect(markdown).toContain('### 2.9 Live calls');
    expect(markdown).toContain('Calls matched to this component: 1 of 1 observed.');
    expect(markdown).toContain('https://addresssuggest-eu.amazon.com/suggest');
    expect(markdown).toContain('Response body: {"suggestions":["Bengaluru"]}');
    expect(markdown).toContain('Called from: fetchLocation');
    expect(markdown).toContain('### 2.10 Live interaction');
    expect(markdown).toContain('navigator.geolocation.getCurrentPosition');
    expect(markdown).toContain('1 click(s) inside the component');
  });

  it('renders the not-run wording without a watch', () => {
    const { markdown } = generateMagicMd(shellEvidence(null));
    expect(markdown).toContain('### 2.9 Live calls');
    expect(markdown).toContain('Not run for this capture.');
  });
});
