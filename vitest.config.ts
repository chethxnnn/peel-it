import { defineConfig } from 'vitest/config';

// Deliberately separate from vite.config.ts: tests exercise pure modules
// (geometry, formatting) and must not pull in the CRXJS plugin.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
