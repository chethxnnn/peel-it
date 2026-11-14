import { describe, expect, it } from 'vitest';
import {
  climbChild,
  climbParent,
  elementDescriptor,
  hoverStack,
  stackTop,
  type PickNode,
} from '../src/content/pick';
import { extractSprite } from '../src/capture/visual-spec';
import { relatedMatch, type RelatedFacts } from '../src/capture/dom-digest';

function node(parent: PickNode | null = null, firstChild: PickNode | null = null): PickNode {
  return { parentElement: parent, firstElementChild: firstChild };
}

describe('elementDescriptor', () => {
  it('prefers the id', () => {
    expect(
      elementDescriptor({ tag: 'DIV', id: 'glow-ingress-block', classes: ['a'], text: 'x' }),
    ).toBe('div#glow-ingress-block');
  });
  it('falls back to first class, then text, then bare tag', () => {
    expect(elementDescriptor({ tag: 'SPAN', id: '', classes: ['nav-line-1'], text: '' })).toBe(
      'span.nav-line-1',
    );
    expect(elementDescriptor({ tag: 'BUTTON', id: '', classes: [], text: 'Search now' })).toBe(
      'button "Search now"',
    );
    expect(elementDescriptor({ tag: 'I', id: '', classes: [], text: '' })).toBe('i');
  });
});

describe('pick climb', () => {
  it('climbs to parents and reverses with child', () => {
    const grand = node();
    const parent = node(grand);
    const child = node(parent);
    let stack = hoverStack(child as never);
    stack = climbParent(stack as never) as never[];
    expect(stackTop(stack as never)).toBe(parent);
    stack = climbParent(stack as never) as never[];
    expect(stackTop(stack as never)).toBe(grand);
    // No parent above grand: stack unchanged.
    const before = stack;
    stack = climbParent(stack as never) as never[];
    expect(stack).toEqual(before);
    // Child reverses the climbs.
    stack = climbChild(stack as never) as never[];
    expect(stackTop(stack as never)).toBe(parent);
    stack = climbChild(stack as never) as never[];
    expect(stackTop(stack as never)).toBe(child);
  });

  it('descends into the first element child from the base', () => {
    const kid = node();
    const base = node(null, kid);
    const stack = climbChild(hoverStack(base));
    expect(stackTop(stack)).toBe(kid);
  });
});

describe('extractSprite', () => {
  it('extracts sheet, position and size, withholding query values', () => {
    const fact = extractSprite({
      backgroundImage: 'url("https://m.media-amazon.com/images/G/31/sprites/nav-sprite.png?x=secret")',
      backgroundPosition: '-110px -5px',
      backgroundSize: '512px 256px',
    });
    expect(fact?.kind).toBe('background');
    expect(fact?.image).toBe('https://m.media-amazon.com/images/G/31/sprites/nav-sprite.png');
    expect(fact?.position).toBe('-110px -5px');
    expect(fact?.size).toBe('512px 256px');
  });
  it('returns null for none and gradients', () => {
    expect(
      extractSprite({ backgroundImage: 'none', backgroundPosition: '0px 0px', backgroundSize: 'auto' }),
    ).toBeNull();
    expect(
      extractSprite({
        backgroundImage: 'linear-gradient(red, blue)',
        backgroundPosition: '0px 0px',
        backgroundSize: 'auto',
      }),
    ).toBeNull();
  });
});

describe('relatedMatch', () => {
  const base: RelatedFacts = {
    id: '',
    classes: [],
    hidden: false,
    empty: false,
    isTemplate: false,
    referenced: false,
  };
  it('referenced ids always count', () => {
    expect(relatedMatch({ ...base, referenced: true }, [])).toBe(true);
  });
  it('named + parked counts; named + visible + populated does not', () => {
    expect(
      relatedMatch({ ...base, id: 'glow-popover-template', hidden: true }, ['glow']),
    ).toBe(true);
    expect(
      relatedMatch({ ...base, id: 'glow-ingress-block', classes: ['x'] }, ['glow']),
    ).toBe(false);
    expect(
      relatedMatch({ ...base, id: 'unrelated', hidden: true }, ['glow']),
    ).toBe(false);
  });
  it('named + merely empty does NOT count (v0.6.2: service singletons are not relatives)', () => {
    expect(
      relatedMatch({ ...base, id: 'yt-guide-manager', empty: true }, ['guide']),
    ).toBe(false);
  });
  it('templates count when named', () => {
    expect(
      relatedMatch({ ...base, id: 'search-results-template', isTemplate: true }, ['search']),
    ).toBe(true);
  });
});
