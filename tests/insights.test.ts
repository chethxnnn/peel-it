import { describe, expect, it } from 'vitest';
import { approxTokens, parseColor } from '../src/sidepanel/insights';

describe('parseColor', () => {
  it('turns computed rgb into uppercase hex', () => {
    expect(parseColor('rgb(17, 17, 17)')).toEqual({ hex: '#111111', alphaPct: null });
  });
  it('keeps alpha as a percentage', () => {
    expect(parseColor('rgba(0, 0, 0, 0.08)')).toEqual({ hex: '#000000', alphaPct: 8 });
  });
  it('rejects values it cannot paint as a swatch', () => {
    expect(parseColor('linear-gradient(red, blue)')).toBeNull();
  });
});

describe('approxTokens', () => {
  it('formats thousands', () => {
    expect(approxTokens('x'.repeat(36000))).toBe('9.0k tokens');
    expect(approxTokens('x'.repeat(400))).toBe('100 tokens');
  });
});
