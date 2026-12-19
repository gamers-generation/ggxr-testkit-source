// SPDX-License-Identifier: GPL-3.0-only
// JVM unit tests of the Android layer's pure Kotlin (SPAKE2, adb wire format, helper allowlist):
//   node mobile/tools/android-unit-test.mjs
// Uses the same toolchain environment as the android-* scripts (scripts/android-env.mjs). Needs the SDK (android:setup).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { androidDir, toolEnv, sdkState } from '../../scripts/android-env.mjs';

const s = sdkState();
if (!s.jdk || !s.platform) {
  console.error('The Android toolchain is not installed. Run: npm run android:setup');
  process.exit(2);
}
const gradlew = path.join(androidDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
const r = spawnSync(gradlew, [':app:testDebugUnitTest', '--console=plain', ...process.argv.slice(2)], { cwd: androidDir, env: toolEnv(), stdio: 'inherit', shell: process.platform === 'win32' });
if (r.status === 0) console.log(`Reports: ${path.join(androidDir, 'app', 'build', 'reports', 'tests', 'testDebugUnitTest', 'index.html')}`);
process.exit(r.status ?? 1);
