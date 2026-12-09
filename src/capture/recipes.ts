import type { RecipeResult } from '../shared/evidence';
import { redactSecrets } from './redact';

/**
 * The REA-5 recipe engine (Magic MD sections 0.1 and 2.8).
 *
 * Peel It runs REA's first pass itself at capture time: the fingerprint
 * tables from the FINAL format file, expressed as data, searched over
 * the page's bundle text. A hit is an OBSERVATION of the marker; the
 * identification stays an inference for the MD's reader, exactly as
 * REA-5 prescribes. A miss is a bounded negative: the row records how
 * many files and bytes were searched, never a claim of absence.
 *
 * This module is pure: bundle text in, result rows out. Fetching lives
 * in the service worker.
 */

export interface Recipe {
  id: string;
  label: string;
  table: 1 | 2 | 3 | 'simulation' | 'component';
  /**
   * Markers, searched in order. Strings match literally; RegExps match
   * by pattern. PRECISION RULE (learned from a live false positive,
   * 14 Nov 2026): short or common-word markers are forbidden as bare
   * substrings - the word "ably" inside "probably" in an HLS video
   * library once produced a fake "Hosted realtime" finding on
   * amazon.in. Ambiguous tokens must arrive as anchored regexes or as
   * distinctive compound strings. A missed detection is a bounded
   * negative (honest); a false positive is a lie in the evidence.
   */
  markers: (string | RegExp)[];
}

export const RECIPES: Recipe[] = [
  // Table 1 - framework and rendering.
  { id: 'nextjs', label: 'Next.js', table: 1, markers: ['__NEXT_DATA__', '/_next/static/'] },
  { id: 'react', label: 'React', table: 1, markers: ['data-reactroot', 'react-dom', 'ReactDOM'] },
  { id: 'nuxt', label: 'Nuxt', table: 1, markers: ['__NUXT__'] },
  { id: 'vue', label: 'Vue', table: 1, markers: ['data-v-', '__vue__', 'vue-router', 'v-cloak'] },
  { id: 'svelte', label: 'Svelte', table: 1, markers: [/\bsvelte-[a-z0-9]{5,8}\b/, 'svelte/internal', '__svelte'] },
  { id: 'angular', label: 'Angular', table: 1, markers: ['ng-version'] },
  { id: 'threejs', label: 'Three.js', table: 1, markers: ['WebGLRenderer', /\bTHREE\.(Scene|Mesh|PerspectiveCamera|WebGLRenderer|Vector3)\b/] },
  { id: 'react-three-fiber', label: 'React Three Fiber', table: 1, markers: ['@react-three/fiber', 'react-three-fiber'] },
  { id: 'gltf', label: 'GLTF models (.glb / gltf assets)', table: 1, markers: [/["'][^"'\s]+\.glb["']/, 'GLTFLoader', /["'][^"'\s]+\.gltf["']/] },
  { id: 'dom-name-tags', label: 'DOM-overlay name-tags (Vector3.project)', table: 1, markers: ['Vector3.project'] },
  { id: 'preact', label: 'Preact', table: 1, markers: ['__PREACT_DEVTOOLS__', /\bpreact\/(hooks|compat)\b/] },
  { id: 'solid', label: 'SolidJS', table: 1, markers: ['solid-js', '_$HY'] },
  { id: 'astro', label: 'Astro', table: 1, markers: ['astro-island', 'astro:'] },
  { id: 'remix', label: 'Remix / React Router framework', table: 1, markers: ['__remixContext', '__reactRouterContext'] },
  { id: 'qwik', label: 'Qwik', table: 1, markers: ['qwikloader', 'q:container'] },
  { id: 'jquery', label: 'jQuery', table: 1, markers: [/jQuery\s+v\d/, /\bjquery\.fn\b/i] },
  { id: 'alpine', label: 'Alpine.js', table: 1, markers: ['Alpine.start', 'x-data'] },
  { id: 'htmx', label: 'htmx', table: 1, markers: ['htmx.org', 'hx-get', 'hx-post'] },
  // v1.2: Tailwind v4 ships no banner in production; its CSS keeps --tw-
  // properties and theme layers, and its JSX keeps utility class strings.
  {
    id: 'tailwind',
    label: 'Tailwind CSS',
    table: 1,
    markers: ['tailwindcss', '--tw-', '@layer theme,base,components,utilities', '@layer theme, base, components, utilities', /\b(?:bg|text|border)-\[#[0-9a-fA-F]{3,8}\]/, /\bitems-center\b[^"'`]{0,80}\b(?:px|py|gap)-\d/],
  },
  // Table 2 - backend, data, auth.
  { id: 'supabase', label: 'Supabase', table: 2, markers: ['supabase.co', '@supabase/supabase-js', 'supabase-js'] },
  { id: 'firebase', label: 'Firebase', table: 2, markers: ['firebaseapp.com', 'firebaseio.com', 'firestore.googleapis.com', /\binitializeApp\(\s*\{[^}]{0,400}apiKey/, '@firebase/'] },
  { id: 'appwrite', label: 'Appwrite', table: 2, markers: ['appwrite.io', /new\s+Client\(\)\s*\.setEndpoint\(/, '"appwrite"'] },
  { id: 'graphql', label: 'GraphQL API', table: 2, markers: ['__typename', /["'][^"'\s]*\/graphql["'?]/, /\bgql`/] },
  { id: 'magic-link-auth', label: 'Passwordless email-link auth (magic link / OTP)', table: 2, markers: ['signInWithOtp', 'magic link', 'magicLink', 'signInWithEmailLink'] },
  { id: 'oauth', label: 'OAuth', table: 2, markers: ['accounts.google.com/o/oauth2', /["'][^"'\s]*\/oauth2?\/(authorize|token)[^"'\s]*["']/, /\bresponse_type=code\b/, /\bclient_id=/] },
  { id: 'sql-schema', label: 'Embedded SQL schema / migrations', table: 2, markers: [/\bCREATE TABLE\s+(IF NOT EXISTS\s+)?["`]?\w+["`]?\s*\(/i] },
  { id: 'stripe', label: 'Stripe payments', table: 2, markers: ['js.stripe.com', /\bStripe\(\s*["']pk_/] },
  { id: 'algolia', label: 'Algolia search', table: 2, markers: ['algolianet.com', 'algolia.net', 'algoliasearch'] },
  { id: 'sentry', label: 'Sentry error monitoring', table: 2, markers: ['ingest.sentry.io', '@sentry/'] },
  { id: 'segment', label: 'Analytics (Segment / GA / PostHog)', table: 2, markers: ['cdn.segment.com', 'googletagmanager.com', 'posthog.com', /\bgtag\(\s*["']config["']/] },
  // Table 3 - realtime and transport.
  { id: 'socketio', label: 'Socket.IO', table: 3, markers: ['socket.io', 'engine.io'] },
  { id: 'websocket', label: 'Raw WebSocket', table: 3, markers: [/new\s+WebSocket\(/] },
  { id: 'sse', label: 'Server-Sent Events', table: 3, markers: [/new\s+EventSource\(/] },
  { id: 'hosted-realtime', label: 'Hosted realtime (Pusher / Ably)', table: 3, markers: ['pusher.com', 'ably.com', /new\s+Pusher\s*\(/, /new\s+Ably/, /Ably\.Realtime/, /Pusher\.com/] },
  { id: 'supabase-realtime', label: 'Supabase Realtime (channel / broadcast)', table: 3, markers: ['postgres_changes', /\.channel\(\s*["'][^"']+["']\s*\)[\s\S]{0,200}\.subscribe\(/] },
  // Simulation probes (REA-6): signs that "live" content is seeded.
  { id: 'simulation-seed', label: 'Simulation probe: seed / sample data markers', table: 'simulation', markers: ['sample:true', 'sample: true', 'sampleData', 'seedData', 'mockData', 'dummyData'] },
];

/** One fetched bundle, as plain text. */
export interface CorpusFile {
  /** Basename shown in result rows. */
  name: string;
  text: string;
}

const EXCERPT_MAX_CHARS = 200;
const EXCERPT_CONTEXT_BEFORE = 60;

/** Build the redacted excerpt around a hit, capped at 200 chars. */
function buildExcerpt(text: string, hitIndex: number): string {
  const start = Math.max(0, hitIndex - EXCERPT_CONTEXT_BEFORE);
  const raw = text.slice(start, start + EXCERPT_MAX_CHARS);
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  return redactSecrets(collapsed).slice(0, EXCERPT_MAX_CHARS);
}

/**
 * Run every recipe over the corpus. Deterministic order: recipes in
 * table order, files in corpus order, markers in recipe order.
 */
export function runRecipes(
  files: CorpusFile[],
  recipes: Recipe[] = RECIPES,
): RecipeResult[] {
  const bytesSearched = files.reduce((sum, f) => sum + f.text.length, 0);
  return recipes.map((recipe) => {
    for (const file of files) {
      for (const marker of recipe.markers) {
        const hit =
          typeof marker === 'string'
            ? file.text.indexOf(marker)
            : file.text.search(marker);
        if (hit !== -1) {
          return {
            recipeId: recipe.id,
            label: recipe.label,
            table: recipe.table,
            status: 'found' as const,
            file: file.name,
            excerpt: buildExcerpt(file.text, hit),
            boundary: null,
          };
        }
      }
    }
    return {
      recipeId: recipe.id,
      label: recipe.label,
      table: recipe.table,
      status: 'not-found' as const,
      file: null,
      excerpt: null,
      boundary: { filesSearched: files.length, bytesSearched },
    };
  });
}

const MAX_COMPONENT_RECIPES = 8;

/**
 * The component recipe group (Phase 2 static depth): one search per
 * component token, answering the question every reader asks of a
 * static capture - WHICH bundle implements this component, and what
 * code sits around it. Tokens obey the same precision rule as every
 * recipe: at least 5 characters (componentTokens already enforces
 * this), matched literally - ids and classes survive minification
 * because the DOM itself references them.
 *
 * The group closes with a suggestion/autocomplete endpoint probe:
 * URL-shaped strings whose path names a suggestion service. Anchored
 * to quote-delimited URL shapes so the bare word "suggest" in prose
 * or identifiers cannot produce a false hit.
 */
export function componentRecipes(tokens: string[]): Recipe[] {
  const recipes: Recipe[] = tokens.slice(0, MAX_COMPONENT_RECIPES).map((token) => ({
    id: `component:${token}`,
    label: `Component code: "${token}"`,
    table: 'component' as const,
    markers: [token],
  }));
  recipes.push({
    id: 'component:suggestion-endpoint',
    label: 'Suggestion / autocomplete endpoint strings',
    table: 'component',
    markers: [
      /["']https?:\/\/[^"'\s]*(suggest|autocomplete)[^"'\s]*["']/i,
      /["'][^"'\s]*\/(suggest|suggestions|autocomplete)[^"'\s]*["']/i,
    ],
  });
  return recipes;
}

const ORIGIN_PATTERN = /https:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?/g;
const MAX_API_ORIGINS = 50;

/**
 * Extract absolute https origins from bundle text (REA-1: API origins
 * usually live inside the bundles, not on the page's own origin). The
 * page origin itself is excluded; the result is sorted and capped.
 */
export function extractApiOrigins(
  texts: string[],
  pageOrigin: string,
): string[] {
  const origins = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(ORIGIN_PATTERN)) {
      if (match[0] !== pageOrigin) origins.add(match[0]);
    }
  }
  return [...origins].sort().slice(0, MAX_API_ORIGINS);
}
