import { crx } from '@crxjs/vite-plugin';
import { defineConfig } from 'vite';
import manifest from './manifest.json';

// CRXJS reads the MV3 manifest, bundles every entry it references
// (service worker, content script, side panel) and rewrites the paths
// into dist/. The source manifest.json stays the single source of truth.
export default defineConfig({
  plugins: [crx({ manifest })],
  build: {
    // Keep the output predictable: dist/manifest.json at the root so the
    // folder can be loaded unpacked as-is.
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      // Pages not named in the manifest: the Network mode exporter.
      input: {
        offscreen: 'src/offscreen/offscreen.html',
        onboarding: 'src/onboarding/index.html',
      },
    },
  },
});
