// SPDX-License-Identifier: GPL-3.0-only
import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const flavor = process.env.GGXR_FLAVOR === 'public' ? 'public' : 'local';

// Browser client + phone remote (served by the LAN server under /web/, pages at /client and /remote).
// Same test registry as the app (core/runner/host.ts), so the tests are bundled here too.
export default defineConfig({
  root: path.join(here, 'web'),
  base: '/web/',
  define: { __GGXR_FLAVOR__: JSON.stringify(flavor) },
  build: {
    outDir: path.join(here, 'dist', 'web'),
    emptyOutDir: true,
    target: ['es2022', 'chrome100', 'safari15', 'firefox100'],
    sourcemap: false,
    rollupOptions: {
      input: {
        client: path.join(here, 'web', 'client.html'),
        remote: path.join(here, 'web', 'remote.html'),
      },
    },
  },
});
