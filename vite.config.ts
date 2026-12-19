// SPDX-License-Identifier: GPL-3.0-only
import { defineConfig } from 'vite';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const flavor: string = createRequire(import.meta.url)('./scripts/flavor.cjs').resolveFlavor(process.env.GGXR_FLAVOR).flavor;

// Renderer build: core/ is the Vite root, panel.html + test.html are the two pages.
export default defineConfig({
  root: path.join(here, 'core'),
  base: './',
  define: { __GGXR_FLAVOR__: JSON.stringify(flavor) },
  build: {
    outDir: path.join(here, 'dist', 'renderer'),
    emptyOutDir: true,
    target: 'chrome140',
    sourcemap: true,
    rollupOptions: {
      input: {
        panel: path.join(here, 'core', 'panel.html'),
        test: path.join(here, 'core', 'test.html'),
      },
    },
  },
});
