import { describe, expect, it } from 'vitest';
import { stateBase } from '../src/capture/design-detail';
import { compactMagicMd } from '../src/generate/generate';
import { gradientToHex } from '../src/capture/visual-spec';
import { clampRectHorizontally } from '../src/content/geometry';
import { parseColor } from '../src/sidepanel/insights';

describe('v0.9 capture gaps', () => {
  it('derives the base selector of a state rule', () => {
    expect(stateBase('.btn:hover')).toBe('.btn');
    expect(stateBase('.nav a:focus-visible')).toBe('.nav a');
    expect(stateBase('.card:hover .title')).toBe('.card .title');
    expect(stateBase(':hover')).toBeNull();
  });
  it('rewrites gradient colours as hex', () => {
    expect(gradientToHex('linear-gradient(90deg, rgb(255, 0, 0) 0%, rgba(0, 0, 0, 0.5) 100%)')).toBe(
      'linear-gradient(90deg, #ff0000 0%, #000000 50% 100%)',
    );
  });
  it('keeps tall selections, clamps only horizontally', () => {
    expect(clampRectHorizontally({ x: -10, y: -200, width: 2000, height: 3000 }, 1200)).toEqual({ x: 0, y: -200, width: 1200, height: 3000 });
  });
  it('reads the hex-with-opacity colour form', () => {
    expect(parseColor('#000000 at 50% opacity')).toEqual({ hex: '#000000', alphaPct: 50 });
  });
  it('compact MD drops the manual and keeps the evidence', () => {
    const md = '# T\n\n## §0 · EXEC\nlong manual\n## §1 · THE CAPTURE\nq\n## §2 · EVIDENCE\ne\n## §3 · PROGRAM\nlanes\n## §4 · ANSWER\na\n## APPENDIX · MAP\nx\n';
    const out = compactMagicMd(md);
    expect(out).not.toContain('long manual');
    expect(out).not.toContain('PROGRAM');
    expect(out).not.toContain('APPENDIX');
    expect(out).toContain('## §2 · EVIDENCE');
    expect(out).toContain('## §4 · ANSWER');
    expect(out).toContain('compact edition');
  });
});
