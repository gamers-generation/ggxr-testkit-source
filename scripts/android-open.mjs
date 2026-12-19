// SPDX-License-Identifier: GPL-3.0-only
// Opens the native Android project:   npm run android:open
// Android Studio when it is installed (CAPACITOR_ANDROID_STUDIO_PATH or the default install path), otherwise the
// folder in Explorer, with the command-line build steps printed. Android Studio is not required to build the APK.
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { androidDir, toolEnv } from './android-env.mjs';

const candidates = [
  process.env.CAPACITOR_ANDROID_STUDIO_PATH,
  'C:\\Program Files\\Android\\Android Studio\\bin\\studio64.exe',
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Android Studio', 'bin', 'studio64.exe'),
].filter(Boolean);
const studio = candidates.find((p) => existsSync(p));

if (studio) {
  console.log(`[android-open] Android Studio: ${studio}`);
  spawn(studio, [androidDir], { detached: true, stdio: 'ignore', env: toolEnv() }).unref();
} else {
  console.log('[android-open] Android Studio is not installed; opening the project folder.');
  console.log('  Build from the command line instead: npm run android:build');
  if (process.platform === 'win32') spawn('explorer.exe', [androidDir], { detached: true, stdio: 'ignore' }).unref();
  else console.log(`  ${androidDir}`);
}
