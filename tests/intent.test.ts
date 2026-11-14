import { describe, expect, it } from 'vitest';
import { classifyIntent } from '../src/capture/intent';

describe('classifyIntent', () => {
  it('empty note is DEFAULT', () => {
    expect(classifyIntent('')).toBe('DEFAULT');
    expect(classifyIntent('   ')).toBe('DEFAULT');
  });

  it('how-does-it-work notes are FUNCTIONALITY', () => {
    expect(classifyIntent('How does this work?')).toBe('FUNCTIONALITY');
    expect(classifyIntent('what happens behind this button')).toBe('FUNCTIONALITY');
  });

  it('styling questions are UI-DESIGN', () => {
    expect(classifyIntent('What font and colours are used in this layout?')).toBe('UI-DESIGN');
    expect(classifyIntent('how is this animation done, css?')).toBe('UI-DESIGN');
  });

  it('build requests are BUILD and outrank the rest', () => {
    expect(classifyIntent('build this for my project')).toBe('BUILD');
    expect(classifyIntent('clone this card, how does it work?')).toBe('BUILD');
  });

  it('problem reports are DEBUG', () => {
    expect(classifyIntent('this button is broken')).toBe('DEBUG');
    expect(classifyIntent('why is the checkout failing with an error')).toBe('DEBUG');
  });

  it('data questions are DATA', () => {
    expect(classifyIntent('where does this data come from?')).toBe('DATA');
    expect(classifyIntent('which API endpoint feeds this list')).toBe('DATA');
  });

  it('teaching questions are LEARN', () => {
    expect(classifyIntent('explain this like I am five')).toBe('LEARN');
    expect(classifyIntent('how does the Instagram algorithm work')).toBe('LEARN');
  });
});
