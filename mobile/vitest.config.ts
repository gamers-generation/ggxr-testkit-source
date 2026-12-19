// SPDX-License-Identifier: GPL-3.0-only
// Unit tests of the Android layer (npm run android:test). The root vitest config does not list mobile/ (owned elsewhere).
import { defineConfig } from 'vitest/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export default defineConfig({
  root: path.join(here, '..'),
  define: { __GGXR_FLAVOR__: JSON.stringify('public') },
  test: { environment: 'node', include: ['mobile/src/**/*.test.ts', 'scripts/android-*.test.ts'] },
});
