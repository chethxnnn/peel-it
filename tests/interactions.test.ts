import { describe, expect, it } from 'vitest';
import { shapeHtml, summarizeInteractions } from '../src/deep/interactions';

describe('summarizeInteractions', () => {
  it('dedupes and caps text changes, redacting as it goes', () => {
    const summary = summarizeInteractions({
      clicksInComponent: 3,
      clicksElsewhere: 1,
      inputsInComponent: 5,
      mutationCount: 9,
      textChanges: ['Delivering to Bengaluru 560048', 'Delivering to Bengaluru 560048', '{"password": "hunter2secret"}'],
      componentHtmlBefore: '<div>before</div>',
      componentHtmlAfter: '<div>after</div>',
    });
    expect(summary.textChanges).toHaveLength(2);
    expect(JSON.stringify(summary)).not.toContain('hunter2secret');
    expect(summary.clicksInComponent).toBe(3);
  });
});

describe('shapeHtml', () => {
  it('truncates long snapshots and passes null through', () => {
    expect(shapeHtml(null)).toBeNull();
    expect(shapeHtml('<div>' + 'x'.repeat(5000))!.length).toBeLessThanOrEqual(3004);
  });
});
