import { describe, expect, it } from 'vitest';
import { componentRecipes, runRecipes, type CorpusFile } from '../src/capture/recipes';

describe('componentRecipes', () => {
  it('builds one literal recipe per token plus the endpoint probe', () => {
    const recipes = componentRecipes(['twotabsearchtextbox', 'nav-search-bar-form']);
    expect(recipes).toHaveLength(3);
    expect(recipes[0]?.table).toBe('component');
    expect(recipes[2]?.id).toBe('component:suggestion-endpoint');
  });

  it('finds the component token in the implementing bundle', () => {
    const corpus: CorpusFile[] = [
      { name: 'vendor.js', text: 'var a=1;' },
      {
        name: 'NavDesktopUberAsset.js',
        text: 'x(document.getElementById("twotabsearchtextbox")).on("input",fetchSuggest);',
      },
    ];
    const results = runRecipes(corpus, componentRecipes(['twotabsearchtextbox']));
    const hit = results.find((r) => r.recipeId === 'component:twotabsearchtextbox');
    expect(hit?.status).toBe('found');
    expect(hit?.file).toBe('NavDesktopUberAsset.js');
    expect(hit?.excerpt).toContain('twotabsearchtextbox');
  });

  it('finds a quoted suggestion endpoint URL', () => {
    const corpus: CorpusFile[] = [
      { name: 'app.js', text: 'var u="https://completion.amazon.in/search/complete?q="; ' },
      { name: 'sug.js', text: 'fetch("/api/suggestions?prefix=" + q)' },
    ];
    const results = runRecipes(corpus, componentRecipes([]));
    const hit = results.find((r) => r.recipeId === 'component:suggestion-endpoint');
    expect(hit?.status).toBe('found');
  });

  it('does not fire on the bare word suggestions in prose', () => {
    const corpus: CorpusFile[] = [
      { name: 'copy.js', text: 'var label = suggestions are shown below the box when typing;' },
    ];
    const results = runRecipes(corpus, componentRecipes([]));
    const hit = results.find((r) => r.recipeId === 'component:suggestion-endpoint');
    expect(hit?.status).toBe('not-found');
    expect(hit?.boundary?.filesSearched).toBe(1);
  });

  it('reports a bounded negative for an absent token', () => {
    const corpus: CorpusFile[] = [{ name: 'a.js', text: 'nothing relevant here' }];
    const results = runRecipes(corpus, componentRecipes(['glow-ingress-block']));
    const miss = results.find((r) => r.recipeId === 'component:glow-ingress-block');
    expect(miss?.status).toBe('not-found');
    expect(miss?.boundary?.bytesSearched).toBe(corpus[0]!.text.length);
  });
});
