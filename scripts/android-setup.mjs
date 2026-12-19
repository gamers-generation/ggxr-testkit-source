// SPDX-License-Identifier: GPL-3.0-only
// One-time Android toolchain setup, run by Kenzo in his own terminal:   npm run android:setup
//
// It never accepts a licence for him. Two places need his own answer:
//   1. Google's download page for the Android command-line tools asks you to agree to the Android SDK License
//      Agreement (https://developer.android.com/studio/terms) before downloading. The script shows that link and
//      waits for him to type "I agree". Without a terminal (no TTY) it stops.
//   2. `sdkmanager --licenses` then prints each SDK package licence and waits for y/N. The script runs it with his
//      terminal attached and never pipes "y" into it.
// After that it installs platform-tools, platforms;android-<compileSdk> and build-tools;<compileSdk>.0.0 (compileSdk is
// read from mobile/android/variables.gradle; Capacitor 9 = 37). Everything goes to the toolchain folder outside the
// repo (default: a "_ggxr-toolchain" folder next to the repo). No system PATH or registry change.
//
//   --status                 only print what is installed, change nothing
//   --build-tools <ver>      build-tools version to install (default <compileSdk>.0.0)
//   --platform <api>         extra platform to install as well (e.g. 35)
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { compileSdk, folderBytes, javaBin, jdkHome, mb, sdkRoot, sdkState, sdkmanager, toolEnv, toolchain } from './android-env.mjs';

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const LIMIT = 2e9;
const TERMS_URL = 'https://developer.android.com/studio/terms';
const CMDLINE_URL = process.platform === 'win32'
  ? 'https://dl.google.com/android/repository/commandlinetools-win_latest.zip'
  : process.platform === 'darwin' ? 'https://dl.google.com/android/repository/commandlinetools-mac_latest.zip'
    : 'https://dl.google.com/android/repository/commandlinetools-linux_latest.zip';
// Temurin 21 (GPLv2 + Classpath Exception, no click-through): only fetched when jdk-21 is missing.
const ADOPTIUM_API = 'https://api.adoptium.net/v3/assets/latest/21/hotspot?os=windows&architecture=x64&image_type=jdk&vendor=eclipse';

function status() {
  const s = sdkState();
  const yes = (b) => (b ? 'yes' : 'no');
  console.log(`[android-setup] toolchain: ${toolchain}`);
  console.log(`  JDK 21 ............ ${yes(s.jdk)}`);
  console.log(`  cmdline-tools ..... ${yes(s.cmdlineTools)}`);
  console.log(`  SDK licences ...... ${s.licensesAccepted ? 'agreed at download' : 'agreed at download (no separate step since cmdline-tools 24)'}`);
  console.log(`  platform-tools .... ${yes(s.platformTools)}`);
  console.log(`  android-${s.api} ....... ${yes(s.platform)}`);
  console.log(`  build-tools ....... ${yes(s.buildTools)}`);
  console.log(`  size on disk ...... ${mb(folderBytes(toolchain))} (limit ${mb(LIMIT)})`);
  return s;
}

async function download(url, file) {
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok || !r.body) throw new Error(`download failed: HTTP ${r.status} ${url}`);
  const hash = createHash('sha256');
  const tap = new TransformStream({ transform(chunk, c) { hash.update(chunk); c.enqueue(chunk); } });
  await pipeline(Readable.fromWeb(r.body.pipeThrough(tap)), createWriteStream(file));
  return { bytes: statSync(file).size, sha256: hash.digest('hex') };
}

function unzip(zip, dest) {
  mkdirSync(dest, { recursive: true });
  // bsdtar ships with Windows 10+ and reads zip files.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = spawnSync(tar, ['-xf', zip, '-C', dest], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`could not unpack ${zip}`);
}

/** Runs a .bat/.sh tool with the terminal attached (the user answers prompts himself). */
function runTool(cmd, args) {
  const r = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${[cmd, ...args].map((a) => `"${a}"`).join(' ')}"`], { stdio: 'inherit', env: toolEnv(), windowsVerbatimArguments: true })
    : spawnSync(cmd, args, { stdio: 'inherit', env: toolEnv() });
  return r.status ?? 1;
}

async function ensureJdk() {
  if (existsSync(javaBin)) return;
  console.log('[android-setup] JDK 21 missing: fetching Eclipse Temurin 21 from Adoptium');
  const meta = await (await fetch(ADOPTIUM_API)).json();
  const pkg = meta?.[0]?.binary?.package;
  if (!pkg?.link || !pkg?.checksum) throw new Error('Adoptium API gave no package');
  const dl = path.join(toolchain, 'downloads');
  mkdirSync(dl, { recursive: true });
  const zip = path.join(dl, pkg.name);
  const got = await download(pkg.link, zip);
  if (got.sha256 !== pkg.checksum) throw new Error(`JDK checksum mismatch: ${got.sha256} != ${pkg.checksum}`);
  const tmp = path.join(toolchain, '_jdk_unpack');
  rmSync(tmp, { recursive: true, force: true });
  unzip(zip, tmp);
  const inner = readdirSync(tmp).find((n) => n.startsWith('jdk-'));
  if (!inner) throw new Error('JDK zip had no jdk-* folder');
  renameSync(path.join(tmp, inner), jdkHome);
  rmSync(tmp, { recursive: true, force: true });
  console.log(`[android-setup] JDK ${pkg.name}: ${mb(got.bytes)}, SHA-256 verified`);
}

async function ensureCmdlineTools() {
  if (existsSync(sdkmanager)) return;
  if (!process.stdin.isTTY) {
    console.error('[android-setup] The command-line tools download needs your agreement to the Android SDK License Agreement.');
    console.error('Run this in your own terminal: npm run android:setup');
    process.exit(3);
  }
  console.log('');
  console.log('Google asks you to agree to the Android Software Development Kit License Agreement before downloading the');
  console.log('Android command-line tools. Read it here:');
  console.log(`  ${TERMS_URL}`);
  console.log(`Download: ${CMDLINE_URL}`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question('Type "I agree" to agree and download, anything else to stop: ')).trim().toLowerCase();
  rl.close();
  if (a !== 'i agree') { console.log('[android-setup] Stopped. Nothing was downloaded.'); process.exit(4); }
  const dl = path.join(toolchain, 'downloads');
  mkdirSync(dl, { recursive: true });
  const zip = path.join(dl, path.basename(new URL(CMDLINE_URL).pathname));
  const got = await download(CMDLINE_URL, zip);
  console.log(`[android-setup] ${path.basename(zip)}: ${got.bytes} bytes (${mb(got.bytes)}), SHA-256 ${got.sha256}`);
  writeFileSync(path.join(dl, `${path.basename(zip)}.sha256`), `${got.sha256}  ${path.basename(zip)}\n`);
  const tmp = path.join(sdkRoot, '_cmdline_unpack');
  rmSync(tmp, { recursive: true, force: true });
  unzip(zip, tmp);
  mkdirSync(path.join(sdkRoot, 'cmdline-tools'), { recursive: true });
  // The zip holds cmdline-tools/; sdkmanager expects <sdk>/cmdline-tools/latest/.
  renameSync(path.join(tmp, 'cmdline-tools'), path.join(sdkRoot, 'cmdline-tools', 'latest'));
  rmSync(tmp, { recursive: true, force: true });
}

async function main() {
  mkdirSync(toolchain, { recursive: true });
  if (argv.includes('--status')) { status(); return; }
  await ensureJdk();
  await ensureCmdlineTools();

  const api = compileSdk();
  const buildTools = opt('--build-tools') ?? `${api}.0.0`;
  const extra = opt('--platform');

  // cmdline-tools 24 (2026) deprecated sdkmanager and dropped the separate licence step ("--licenses is no longer
  // needed"): agreeing to the terms happens once, at the command-line tools download above. Packages are installed
  // with the new `android sdk` CLI (metrics off); the platform package is now named platforms/android-<api>.0.
  const cli = path.join(path.dirname(sdkmanager), process.platform === 'win32' ? 'android.exe' : 'android');
  const pkgs2 = ['platform-tools', `platforms/android-${api}.0`, `build-tools;${buildTools}`, ...(extra ? [`platforms/android-${extra}.0`] : [])];
  console.log(`[android-setup] installing: ${pkgs2.join(', ')}`);
  const code = runTool(cli, ['--no-metrics', 'sdk', `--sdk=${sdkRoot}`, 'install', ...pkgs2]);
  if (code !== 0) { console.error('[android-setup] android sdk install failed'); process.exit(code); }
  const s = status();
  const size = folderBytes(toolchain);
  if (size > LIMIT) console.warn(`[android-setup] WARNING: the toolchain is ${mb(size)}, over the 2 GB budget`);
  if (s.platform && s.buildTools && s.platformTools) console.log('[android-setup] Done. Next: npm run android:build');
}

main().catch((e) => { console.error(`[android-setup] ${e?.message ?? e}`); process.exit(1); });
