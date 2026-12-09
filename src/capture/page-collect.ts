import type {
  NetworkSummary,
  ScriptInventory,
  StorageHints,
} from '../shared/evidence';
import { maskStorageKey } from './storage-mask';
import { scrubTokenLike } from './redact';

/**
 * Pipeline steps C5, C6 and C7: the page-level collectors. Everything
 * here reads only what the browser exposes to the page itself, at Go
 * time, and degrades honestly: blocked storage yields an empty key
 * list, missing resource timing yields an empty inventory, and the
 * network section carries its own scope note so nobody mistakes it
 * for a HAR.
 */

const MAX_NETWORK_ENTRIES = 150;
const MAX_STORAGE_KEYS = 100;
const MAX_INLINE_FINGERPRINTS = 5;

// -- C5: script and stylesheet inventory ------------------------------

function resourceSizes(): Map<string, number> {
  const sizes = new Map<string, number>();
  for (const entry of performance.getEntriesByType('resource')) {
    const timing = entry as PerformanceResourceTiming;
    if (timing.transferSize > 0 && !sizes.has(timing.name)) {
      sizes.set(timing.name, timing.transferSize);
    }
  }
  return sizes;
}

/** FNV-1a 32-bit hash, hex. A fingerprint, never the content. */
export function fingerprintText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function collectScriptInventory(): ScriptInventory {
  const sizes = resourceSizes();
  const resources: ScriptInventory['resources'] = [];
  const inlineTexts: string[] = [];

  for (const script of document.scripts) {
    if (script.src !== '') {
      resources.push({
        url: scrubTokenLike(script.src),
        kind: 'script',
        transferSizeBytes: sizes.get(script.src) ?? null,
      });
    } else {
      inlineTexts.push(script.textContent ?? '');
    }
  }
  for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
    const href = (link as HTMLLinkElement).href;
    if (href !== '') {
      resources.push({
        url: scrubTokenLike(href),
        kind: 'stylesheet',
        transferSizeBytes: sizes.get(href) ?? null,
      });
    }
  }

  return {
    resources,
    inlineScriptCount: inlineTexts.length,
    inlineFingerprints: inlineTexts
      .slice(0, MAX_INLINE_FINGERPRINTS)
      .map((text) => `${fingerprintText(text)} (${text.length} chars)`),
  };
}

/**
 * The raw script URLs the worker should fetch for the recipe pass
 * (v0.7.0). Two fixes over reading the inventory:
 *   1. The inventory's URLs are SCRUBBED for display; fetching a
 *      scrubbed URL ("chunk-AbCd....js") 404s, so the recipe pass
 *      silently lost any bundle whose path carried a hash or token.
 *      These raw URLs go to the worker only and are never stored.
 *   2. document.scripts misses every lazily imported chunk (Vite,
 *      webpack, Next.js code splitting load most of an app that way),
 *      so script resources from resource timing are added after the
 *      tag-declared ones.
 */
/**
 * v0.9.0 (gap 7): inline script text for the recipe pass. Frameworks
 * bootstrapped inline (Next.js __NEXT_DATA__, Nuxt, Remix context,
 * analytics snippets) were fingerprinted but never searched. JSON data
 * islands are kept too: their keys name the data model. Capped.
 */
export function collectInlineScripts(maxTotal = 1_500_000): string[] {
  const out: string[] = [];
  let total = 0;
  for (const script of document.querySelectorAll('script:not([src])')) {
    const text = script.textContent ?? '';
    if (text.trim() === '') continue;
    if (total + text.length > maxTotal) break;
    total += text.length;
    out.push(text);
  }
  return out;
}

export function collectFetchableScriptUrls(limit = 30): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string): void => {
    if (raw === '' || seen.has(raw)) return;
    if (!raw.startsWith('http://') && !raw.startsWith('https://')) return;
    seen.add(raw);
    urls.push(raw);
  };
  for (const script of document.scripts) add(script.src);
  // v1.2: stylesheets too (Tailwind, CSS-in-JS output and design tokens live there).
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]')) add(link.href);
  for (const entry of performance.getEntriesByType('resource')) {
    const timing = entry as PerformanceResourceTiming;
    let path = '';
    try {
      path = new URL(timing.name).pathname;
    } catch {
      continue;
    }
    if (timing.initiatorType === 'script' || /\.(m?js|css)$/i.test(path)) add(timing.name);
  }
  return urls.slice(0, limit);
}

// -- C6: network summary from resource timing -------------------------

export function collectNetworkSummary(): NetworkSummary {
  const all = performance.getEntriesByType(
    'resource',
  ) as PerformanceResourceTiming[];
  const entries: NetworkSummary['entries'] = [];
  const apiOrigins = new Set<string>();
  const dataOrigins = new Set<string>();
  const assetOrigins = new Set<string>();
  // Gap 8: data endpoints vs static hosts, from the WHOLE page
  // lifetime (not only the listed entries).
  for (const timing of all) {
    let origin: string;
    try {
      origin = new URL(timing.name).origin;
    } catch {
      continue;
    }
    if (['fetch', 'xmlhttprequest', 'beacon'].includes(timing.initiatorType)) {
      dataOrigins.add(origin);
    } else {
      assetOrigins.add(origin);
    }
  }
  for (const o of dataOrigins) assetOrigins.delete(o);

  for (const timing of all.slice(-MAX_NETWORK_ENTRIES)) {
    let url: URL;
    try {
      url = new URL(timing.name);
    } catch {
      continue;
    }
    // Path only: the query string never leaves this function. The path
    // itself is also scrubbed, because some sites (Amazon telemetry
    // beacons) embed session tokens and dashed ids INSIDE the path.
    entries.push({
      origin: url.origin,
      path: scrubTokenLike(url.pathname),
      initiatorType: timing.initiatorType,
      durationMs: Math.round(timing.duration),
      transferSizeBytes: timing.transferSize > 0 ? timing.transferSize : null,
    });
    if (url.origin !== window.location.origin || url.pathname.startsWith('/api/')) {
      apiOrigins.add(url.origin);
    }
  }

  return {
    entries,
    totalRequestsSeen: all.length,
    apiOrigins: [...apiOrigins].sort(),
    dataOrigins: [...dataOrigins].sort(),
    assetOrigins: [...assetOrigins].sort(),
    note: 'Approximation from Performance resource timing (page lifetime, latest 150 entries): request methods, status codes, headers and WebSocket handshakes are not visible here. This is not a HAR.',
  };
}

// -- C7: storage key names and framework markers ----------------------

function storageKeys(storage: Storage): string[] {
  try {
    // Key names only, and masked at the source: a name that embeds a
    // session or client token is cut down here, so neither the
    // evidence JSON nor anything rendered from it can leak the id
    // (see storage-mask.ts).
    return Object.keys(storage).slice(0, MAX_STORAGE_KEYS).map(maskStorageKey);
  } catch {
    // Sandboxed frames and strict cookie settings can block storage
    // outright. An empty list plus the caller's warning is the honest
    // result.
    return [];
  }
}

export function collectStorageHints(): StorageHints {
  const markers: string[] = [];
  if (document.getElementById('__NEXT_DATA__') !== null) {
    markers.push('script#__NEXT_DATA__ present (Next.js data island)');
  }
  if (document.getElementById('__next') !== null) {
    markers.push('#__next root element (Next.js / React mount)');
  }
  if (document.getElementById('__NUXT__') !== null) {
    markers.push('#__NUXT__ present (Nuxt data island)');
  }
  if (document.querySelector('[data-reactroot]') !== null) {
    markers.push('[data-reactroot] attribute (React root)');
  }
  if (document.querySelector('[ng-version]') !== null) {
    markers.push('[ng-version] attribute (Angular)');
  }
  if (document.querySelector('[data-server-rendered]') !== null) {
    markers.push('[data-server-rendered] attribute (Vue SSR)');
  }
  if (document.querySelector('[class*="svelte-"]') !== null) {
    markers.push('svelte- scoped classes in DOM (Svelte)');
  }

  return {
    localStorageKeys: storageKeys(window.localStorage),
    sessionStorageKeys: storageKeys(window.sessionStorage),
    detectedMarkers: markers,
  };
}
