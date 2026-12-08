import { describe, expect, it } from 'vitest';
import {
  extractApiOrigins,
  runRecipes,
  type CorpusFile,
} from '../src/capture/recipes';

const supabaseBundle: CorpusFile = {
  name: 'app-main.js',
  text: [
    'import { createClient } from "@supabase/supabase-js";',
    'const client = createClient("https://demo.supabase.co", "anon-key");',
    'await client.auth.signInWithOtp({ email });',
    'const channel = client.channel("room-1"); channel.subscribe();',
  ].join('\n'),
};

const socketBundle: CorpusFile = {
  name: 'vendor.js',
  text: 'const io = require("socket.io-client"); io("https://chat.example.com"); /* engine.io */',
};

const cleanBundle: CorpusFile = {
  name: 'plain.js',
  text: 'function add(a, b) { return a + b; } console.log(add(1, 2));',
};

function rowFor(results: ReturnType<typeof runRecipes>, id: string) {
  const row = results.find((r) => r.recipeId === id);
  if (row === undefined) throw new Error(`missing recipe row ${id}`);
  return row;
}

describe('runRecipes', () => {
  it('hits Supabase and magic-link auth in Table 2', () => {
    const results = runRecipes([supabaseBundle]);
    const supabase = rowFor(results, 'supabase');
    expect(supabase.table).toBe(2);
    expect(supabase.status).toBe('found');
    expect(supabase.file).toBe('app-main.js');
    expect(supabase.excerpt).toContain('supabase.co');

    const magic = rowFor(results, 'magic-link-auth');
    expect(magic.table).toBe(2);
    expect(magic.status).toBe('found');
    expect(magic.excerpt).toContain('signInWithOtp');

    expect(rowFor(results, 'supabase-realtime').status).toBe('found');
  });

  it('hits Socket.IO in Table 3', () => {
    const results = runRecipes([socketBundle]);
    const socket = rowFor(results, 'socketio');
    expect(socket.table).toBe(3);
    expect(socket.status).toBe('found');
    expect(socket.excerpt).toContain('socket.io');
  });

  it('a clean bundle yields bounded negatives with byte counts', () => {
    const results = runRecipes([cleanBundle]);
    for (const row of results) {
      expect(row.status).toBe('not-found');
      expect(row.file).toBeNull();
      expect(row.excerpt).toBeNull();
      expect(row.boundary).toEqual({
        filesSearched: 1,
        bytesSearched: cleanBundle.text.length,
      });
    }
  });

  it('caps excerpts at 200 chars and redacts secrets inside them', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c';
    const padded =
      'x'.repeat(150) +
      ` createClient("https://demo.supabase.co", "${jwt}") ` +
      'y'.repeat(150);
    const results = runRecipes([{ name: 'big.js', text: padded }]);
    const excerpt = rowFor(results, 'supabase').excerpt;
    if (excerpt === null) throw new Error('expected an excerpt');
    expect(excerpt.length).toBeLessThanOrEqual(200);
    expect(excerpt).not.toContain(jwt);
  });

  it('an empty corpus reports a zero-byte boundary', () => {
    const results = runRecipes([]);
    expect(rowFor(results, 'react').boundary).toEqual({
      filesSearched: 0,
      bytesSearched: 0,
    });
  });
});

describe('extractApiOrigins', () => {
  it('collects foreign https origins, excludes the page origin, sorts', () => {
    const origins = extractApiOrigins(
      [
        'fetch("https://api.example.com/v1/items"); load("https://mysite.com/app.js"); img("https://cdn.example.com/a.png"); again("https://api.example.com/v2")',
      ],
      'https://mysite.com',
    );
    expect(origins).toEqual(['https://api.example.com', 'https://cdn.example.com']);
  });
});

// Regression tests for the live amazon.in false positive (14 Nov 2026):
// the bare substring "ably" matched inside "probably" in an HLS video
// library and produced a fake "Hosted realtime" finding. Precision is
// a product rule: a missed hit is an honest bounded negative, a false
// hit is a lie in the evidence.
describe('runRecipes precision (false-positive regressions)', () => {
  const hlsBundle: CorpusFile = {
    name: '91u1iWIbVEL.js',
    text: ',"application/mpegurl"].some(function(e){return /maybe|probably/i.test(t.canPlayType(e))})}(),Gl.supportsNative || !1;',
  };

  it('does not report hosted realtime for the HLS "probably" excerpt', () => {
    const results = runRecipes([hlsBundle]);
    expect(rowFor(results, 'hosted-realtime').status).toBe('not-found');
  });

  it('still detects a real Pusher instantiation', () => {
    const pusher: CorpusFile = {
      name: 'rt.js',
      text: 'const p = new Pusher("key123", { cluster: "ap2" }); p.subscribe("room");',
    };
    expect(rowFor(runRecipes([pusher]), 'hosted-realtime').status).toBe('found');
  });

  it('does not report Supabase Realtime for a plain BroadcastChannel', () => {
    const bc: CorpusFile = {
      name: 'tabs.js',
      text: 'const bc = new BroadcastChannel("sync"); bc.postMessage({ type: "ping" }); function channel(x) { return x; }',
    };
    expect(rowFor(runRecipes([bc]), 'supabase-realtime').status).toBe('not-found');
  });

  it('does not report Supabase for a generic createClient call', () => {
    const generic: CorpusFile = {
      name: 'api.js',
      text: 'export const client = createClient({ baseUrl: "https://api.example.com" });',
    };
    expect(rowFor(runRecipes([generic]), 'supabase').status).toBe('not-found');
  });

  it('does not report Vue for a generic createApp call', () => {
    const generic: CorpusFile = {
      name: 'boot.js',
      text: 'const app = createApp(config); app.start();',
    };
    expect(rowFor(runRecipes([generic]), 'vue').status).toBe('not-found');
  });
});

describe('recipe precision (v0.7.0)', () => {
  const prose: CorpusFile = {
    name: 'prose.js',
    text: 'console.log("probably fine, graphql not used here; firebase-free; created by our oauth-less build; create table later; svelte-like; THREE. steps");',
  };
  it('prose mentions of product names are not findings', () => {
    const results = runRecipes([prose]);
    for (const id of ['firebase', 'graphql', 'oauth', 'sql-schema', 'svelte', 'threejs']) {
      expect(rowFor(results, id).status).toBe('not-found');
    }
  });
  it('code-shaped markers still hit', () => {
    const code: CorpusFile = {
      name: 'app.js',
      text: 'fetch("/api/graphql?op=q"); const app = initializeApp({ apiKey: "x", authDomain: "demo.firebaseapp.com" }); const ws = new WebSocket(url); location.href = "https://idp.example.com/oauth2/authorize?client_id=1";',
    };
    const results = runRecipes([code]);
    for (const id of ['firebase', 'graphql', 'oauth', 'websocket']) {
      expect(rowFor(results, id).status).toBe('found');
    }
  });
});
