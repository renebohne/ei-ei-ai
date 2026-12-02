/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// Scaffold-only config. PWA assets (manifest, sw stub, icon) are plain
// files in public/ and are copied to dist/ verbatim — no plugin needed
// until the M5 offline-caching pass replaces the stub.

export default defineConfig({
  base: './',
  test: {
    // Pure logic tests (src/svg, src/job, src/ebb, src/profiles, src/transport,
    // src/persist) run in plain Node with no DOM. DOM/UI tests opt in per
    // file with a `// @vitest-environment happy-dom` pragma — the same
    // split the architecture rules enforce in the source tree.
    environment: 'node',
  },
});
