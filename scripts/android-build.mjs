// SPDX-License-Identifier: GPL-3.0-only
// Android debug APK:   npm run android:build            (web build + media subset + cap sync + gradle assembleDebug)
//                      npm run android:build -- --no-gradle   (stop after cap sync; works before the SDK is set up)
// Public flavour only: the web bundle is built with __GGXR_FLAVOR__ = 'public' and only the public media pack is read.
// Debug builds are signed with the Android debug key, which Gradle creates under ANDROID_USER_HOME in the toolchain
// folder (not in the repo). Release signing needs mobile/android/keystore.properties (git-ignored; see the P4.9 doc).
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { androidDir, capCli, mb, mobileDir, root, sdkRoot, sdkState, toolEnv } from './android-env.mjs';
import { findPrivateMarker } from './private-markers.mjs';
import { auditBlockedTree } from '../media/tools/license-audit.mjs';

const argv = process.argv.slice(2);
const noGradle = argv.includes('--no-gradle');
const release = argv.includes('--release');

function run(label, cmd, args, opts = {}) {
  console.log(`[android-build] ${label}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) { console.error(`[android-build] ${label} failed (exit ${r.status ?? r.error})`); process.exit(r.status || 1); }
}

// 1. Web bundle for the WebView (mobile/www)
run('web build (public flavour)', process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', path.join(mobileDir, 'vite.config.ts')], { cwd: root });
// 1b. Licence audit of the tracked APK media (media/apk): ledger, allowlist, hashes, blocked media. Fails the build.
run('license audit (media/apk)', process.execPath, [path.join(root, 'media', 'tools', 'license-audit.mjs'), '--flavor', 'public', '--public-dir', path.join(root, 'media', 'apk'), '--ledger', path.join(root, 'media', 'apk', 'LICENSES.json')], { cwd: root });
// 2. Small public media subset, licence-checked
run('media subset', process.execPath, [path.join(root, 'scripts', 'android-media.mjs')], { cwd: root });
// 2b. Public-build guard, as for the public zip: no local-media pack path and no marker hit in any name or text file.
{
  const www = path.join(mobileDir, 'www');
  const bad = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(www, p).replace(/\\/g, '/');
      if (/packs\/(private|local)/i.test(rel) || /^media\/(private|local)/i.test(rel) || findPrivateMarker(rel, 'name')) bad.push(rel);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|html|css|json|txt|svg)$/i.test(e.name)) { const hit = findPrivateMarker(readFileSync(p, 'utf8')); if (hit) bad.push(`${rel} (text)`); }
    }
  };
  walk(www);
  if (bad.length) { bad.slice(0, 20).forEach((b) => console.error(`  local-media content in the APK web bundle: ${b}`)); process.exit(1); }
  const bm = auditBlockedTree(www);
  if (!bm.ok) { bm.errors.slice(0, 20).forEach((e) => console.error(`  FAIL ${e}`)); process.exit(1); }
  console.log('[android-build] public check: no local-media path or marker in mobile/www; blocked-media scan clean');
}

// 3. Copy into the native project
run('cap sync android', process.execPath, [capCli, 'sync', 'android'], { cwd: mobileDir });

// 3b. The synced native assets are what the APK packs: scan them too (blocked media by name, hash and text).
{
  const assets = path.join(androidDir, 'app', 'src', 'main', 'assets', 'public');
  const bm = existsSync(assets) ? auditBlockedTree(assets) : { ok: true, errors: [], checked: 0 };
  if (!bm.ok) { bm.errors.slice(0, 20).forEach((e) => console.error(`  FAIL ${e}`)); console.error('[android-build] blocked media in the synced Android assets'); process.exit(1); }
  console.log(`[android-build] blocked-media scan of the synced assets: ${bm.checked} file(s), clean`);
}

if (noGradle) { console.log('[android-build] --no-gradle: stopped after cap sync'); process.exit(0); }

// 4. Gradle
const s = sdkState();
if (!s.jdk || !s.platform || !s.buildTools) {
  console.error('[android-build] The Android SDK is not set up yet (the licence has to be accepted by you).');
  console.error('Run in your own terminal:  npm run android:setup     then again:  npm run android:build');
  process.exit(2);
}
writeFileSync(path.join(androidDir, 'local.properties'), `sdk.dir=${sdkRoot.replace(/\\/g, '\\\\').replace(/:/g, '\\:')}\n`);
{
  // versionCode is a literal in app/build.gradle (F-Droid reads it); it must equal major*10000+minor*100+patch.
  const v = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version.split(/[.-]/).slice(0, 3).map(Number);
  const want = v[0] * 10000 + v[1] * 100 + v[2];
  const m = /versionCode\s+(\d+)/.exec(readFileSync(path.join(androidDir, 'app', 'build.gradle'), 'utf8'));
  if (!m || Number(m[1]) !== want) { console.error(`[android-build] versionCode in app/build.gradle is ${m?.[1]}, expected ${want} for package.json version`); process.exit(1); }
}
const task = release ? 'assembleRelease' : 'assembleDebug';
const gradlew = path.join(androidDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
if (process.platform === 'win32') {
  run(`gradle ${task}`, process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${gradlew}" ${task} --no-daemon"`], { cwd: androidDir, env: toolEnv(), windowsVerbatimArguments: true });
} else {
  run(`gradle ${task}`, gradlew, [task, '--no-daemon'], { cwd: androidDir, env: toolEnv() });
}

const kind = release ? 'release' : 'debug';
const apkDir = path.join(androidDir, 'app', 'build', 'outputs', 'apk', kind);
const built = path.join(apkDir, release && !existsSync(path.join(androidDir, 'keystore.properties')) ? 'app-release-unsigned.apk' : `app-${kind}.apk`);
if (!existsSync(built)) { console.error(`[android-build] no APK at ${built}`); process.exit(1); }
const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const outDir = path.join(root, 'release', 'android');
mkdirSync(outDir, { recursive: true });
// Release APKs use one stable name pattern so Obtainium (and the release list) can match them: GGXR-Test-Kit-<ver>.apk
const out = path.join(outDir, release ? `GGXR-Test-Kit-${version}.apk` : `GGXR-Test-Kit-${version}-debug.apk`);
copyFileSync(built, out);
console.log(`[android-build] ${path.relative(root, out)} (${mb(statSync(out).size)})`);
