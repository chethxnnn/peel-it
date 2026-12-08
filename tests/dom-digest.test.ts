import { describe, expect, it } from 'vitest';
import { renderDomDigest } from '../src/capture/dom-digest';
import { displayFileName, displayPageUrl } from '../src/generate/generate';
import type { DomDigestNode } from '../src/shared/evidence';

function node(partial: Partial<DomDigestNode>): DomDigestNode {
  return {
    tag: 'div',
    id: null,
    classes: [],
    attrs: {},
    dormant: false,
    text: '',
    children: [],
    truncatedChildren: 0,
    ...partial,
  };
}

describe('renderDomDigest Phase 2 lines', () => {
  it('renders semantic attributes under the element line', () => {
    const out = renderDomDigest(
      node({
        tag: 'form',
        id: 'nav-search-bar-form',
        attrs: { action: '/s', method: 'get' },
        children: [
          node({ tag: 'input', id: 'twotabsearchtextbox', attrs: { name: 'field-keywords', type: 'text', placeholder: 'Search Amazon.in' } }),
        ],
      }),
    );
    expect(out).toContain('[attrs: action="/s" method="get"]');
    expect(out).toContain('name="field-keywords"');
    expect(out).toContain('placeholder="Search Amazon.in"');
  });

  it('flags dormant containers', () => {
    const out = renderDomDigest(node({ tag: 'div', id: 'nav-iss-attach', dormant: true }));
    expect(out).toContain('[dormant container:');
  });

  it('omits the extra lines when there is nothing to say', () => {
    const out = renderDomDigest(node({ tag: 'span', text: 'All' }));
    expect(out).not.toContain('[attrs:');
    expect(out).not.toContain('[dormant container:');
  });
});

describe('displayFileName', () => {
  it('shortens comma-joined bundle pack names', () => {
    expect(displayFileName('a.js,b.js,c.js')).toBe('a.js (bundle pack, 3 files)');
    expect(displayFileName('plain.js')).toBe('plain.js');
  });
});

describe('displayPageUrl', () => {
  it('keeps origin + path and query keys, drops query values', () => {
    const out = displayPageUrl('https://www.amazon.in/s?k=dyson&crid=31LJ7NZ116SG8&sprefix=dyson%2Caps');
    expect(out).toBe('https://www.amazon.in/s (query keys: k, crid, sprefix)');
    expect(out).not.toContain('dyson');
    expect(out).not.toContain('31LJ7NZ116SG8');
  });
  it('passes a queryless URL through', () => {
    expect(displayPageUrl('https://www.amazon.in/')).toBe('https://www.amazon.in/');
  });
});

describe('relatedTokens (v0.6.3)', () => {
  it('derives identity from the root name only, with stopwords removed', async () => {
    const { relatedTokens } = await import('../src/capture/dom-digest');
    const tokens = relatedTokens({
      id: 'contents',
      classList: ['style-scope', 'ytd-rich-grid-renderer'],
    });
    expect(tokens).toContain('ytd-rich-grid-renderer');
    expect(tokens).not.toContain('contents');
    expect(tokens).not.toContain('style');
    expect(tokens).not.toContain('scope');
    expect(tokens).not.toContain('button');
    expect(tokens).not.toContain('title');
  });
  it('keeps distinctive fragments of a named root', async () => {
    const { relatedTokens } = await import('../src/capture/dom-digest');
    const tokens = relatedTokens({ id: 'glow-ingress-block', classList: [] });
    // 'glow' itself is 4 chars and stays below the fragment floor on
    // purpose; 'ingress' and the full id carry the identity.
    expect(tokens).toContain('ingress');
    expect(tokens).toContain('glow-ingress-block');
    expect(tokens).not.toContain('glow');
  });
});

describe('relatedTokens (v0.6.5)', () => {
  it('excludes ancestor scoping stamps and takes identity from the tag', async () => {
    const { relatedTokens } = await import('../src/capture/dom-digest');
    const tokens = relatedTokens({
      id: '',
      tagName: 'YT-SEARCHBOX',
      classList: ['ytSearchboxComponentHost', 'ytd-masthead', 'style-scope'],
      parentElement: { tagName: 'YTD-MASTHEAD', parentElement: null },
    });
    expect(tokens).toContain('searchbox');
    expect(tokens).toContain('ytsearchboxcomponenthost');
    expect(tokens).not.toContain('ytd-masthead');
    expect(tokens).not.toContain('style-scope');
  });
});

describe('scrubAttr (v0.7.0 privacy)', () => {
  it('withholds URL queries in href/action and scrubs tokens', async () => {
    const { scrubAttr } = await import('../src/capture/dom-digest');
    expect(scrubAttr('href', '/cart?session=AbC123XyZ789QwErTy456')).toBe('/cart?[query withheld]');
    expect(scrubAttr('data-id', 'AbC123XyZ789QwErTy456')).toBe('AbC1...');
    expect(scrubAttr('aria-label', 'Search Acme')).toBe('Search Acme');
  });
});
