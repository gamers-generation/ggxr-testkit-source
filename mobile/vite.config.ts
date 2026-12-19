// SPDX-License-Identifier: GPL-3.0-only
import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// Android web bundle (Capacitor webDir = mobile/www). Public flavour only: the APK never carries private media or
// private-only tests. Same test registry as the app and the browser client (core/runner/host.ts + loader).
export default defineConfig({
  root: path.join(here, 'src'),
  base: './',
  publicDir: false,
  define: { __GGXR_FLAVOR__: JSON.stringify('public') },
  build: {
    outDir: path.join(here, 'www'),
    emptyOutDir: true,
    // Android System WebView updates through Play; 100+ covers Android 8+ devices that are kept up to date.
    target: ['es2022', 'chrome100'],
    sourcemap: false,
    // output.html: the test page on an external display (SecondScreen plugin's Presentation WebView).
    rollupOptions: { input: { index: path.join(here, 'src', 'index.html'), output: path.join(here, 'src', 'output.html') } },
  },
});
