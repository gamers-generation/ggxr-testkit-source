// SPDX-License-Identifier: GPL-3.0-only
import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: { __GGXR_FLAVOR__: JSON.stringify(process.env.GGXR_FLAVOR === 'public' ? 'public' : 'local') },
  test: {
    // The 3840x2160 pixel tests and the pack-release split test take several seconds on a loaded machine.
    testTimeout: 30_000,
    environment: 'node',
    // tokens.css is inlined into the Quick check report (?raw), so it has to load in tests too.
    css: { include: [/tokens\.css/] },
    include: [
      'core/**/*.test.ts',
      'app/**/*.test.ts',
      'web/**/*.test.ts',
      'media/**/*.test.mjs',
      'media/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
  },
});
