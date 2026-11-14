import { describe, expect, it } from 'vitest';
import { assembleEvidence, type CaptureParts } from '../src/capture/assemble';

function minimalParts(): CaptureParts {
  return {
    jobId: 'job-test-1',
    note: 'how does this work?',
    intentProfile: 'FUNCTIONALITY',
    captureFacts: {
      url: 'https://example.com/shop',
      title: 'Example Shop',
      capturedAt: '2026-11-14T16:00:00.000Z',
      language: 'en',
      viewport: { width: 1440, height: 900 },
      devicePixelRatio: 2,
      selection: {
        kind: 'region',
        rect: { x: 10, y: 20, width: 300, height: 200 },
        elementTag: null,
        elementLabel: null,
      },
    },
    visualSpec: 'Region: 300 x 200 px.',
    domDigest: { root: null, rendered: '(none)', elementCount: 0, relatedCount: 0 },
    styleSummary: { fonts: [], palette: [], spacingScalePx: [], radii: [], shadows: [] },
    scriptInventory: { resources: [], inlineScriptCount: 0, inlineFingerprints: [] },
    networkSummary: {
      entries: [],
      totalRequestsSeen: 0,
      apiOrigins: [],
      note: 'Approximation.',
    },
    storageHints: {
      localStorageKeys: [],
      sessionStorageKeys: [],
      detectedMarkers: [],
    },
    recipeReport: null,
    warnings: ['Screenshot failed; the capture has no image.'],
  };
}

describe('assembleEvidence', () => {
  it('produces the full section-mapped Evidence shape', () => {
    const evidence = assembleEvidence(minimalParts());
    expect(evidence.format).toBe('peel-evidence');
    expect(evidence.formatVersion).toBe(1);
    expect(evidence.jobId).toBe('job-test-1');
    // Section 1
    expect(evidence.note).toBe('how does this work?');
    expect(evidence.intentProfile).toBe('FUNCTIONALITY');
    // Section 2 slots all present
    expect(evidence.captureFacts.url).toBe('https://example.com/shop');
    expect(evidence.captureFacts.selection.kind).toBe('region');
    expect(evidence.visualSpec).toContain('Region:');
    expect(evidence.domDigest.elementCount).toBe(0);
    expect(evidence.styleSummary.palette).toEqual([]);
    expect(evidence.scriptInventory.resources).toEqual([]);
    expect(evidence.networkSummary.note).toContain('Approximation');
    expect(evidence.storageHints.detectedMarkers).toEqual([]);
    expect(evidence.recipeReport).toBeNull();
    expect(evidence.warnings).toHaveLength(1);
    // The whole object must survive a JSON round trip unchanged in shape.
    const roundTripped = JSON.parse(JSON.stringify(evidence)) as typeof evidence;
    expect(roundTripped.captureFacts.selection.rect).toEqual({
      x: 10,
      y: 20,
      width: 300,
      height: 200,
    });
  });
});
