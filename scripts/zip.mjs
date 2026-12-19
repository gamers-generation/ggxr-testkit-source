// SPDX-License-Identifier: GPL-3.0-only
// One zip per build: node scripts/zip.mjs [--flavor local|public] [--lite]   (run after scripts/dist.mjs)
// --lite (public only): GGXR-Test-Kit-Lite-<version>.zip with the app and portable.flag but no media; the app offers the
// pack download on first run (core/ui/media-prompt.ts).
// Writes release/<flavor>/<productName> <version>.zip with the unpacked app (win-unpacked contents, the exe runs
// directly, no portable self-extract) and media\ next to the exe. The app finds media\packs\<flavor> through
// path.dirname(process.execPath) (app/media-pack.ts, installDir candidate).
// portable.flag at the root makes the app keep its data in <exe dir>\data (app/portable.ts).
// App files are deflated fast; media is stored (already compressed). Public zips are checked: no packs/local or packs/private
// path, no private marker in any entry name, and the licence audit run on the copy that went into the zip.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { audit, auditBlockedTree } from '../media/tools/license-audit.mjs';
import { blockedName } from '../media/tools/blocked-media.mjs';
import { findPrivateMarker } from './private-markers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const i = argv.indexOf('--flavor');
let fl;
try { fl = createRequire(import.meta.url)('./flavor.cjs').resolveFlavor(i >= 0 ? argv[i + 1] : process.env.GGXR_FLAVOR); } catch (e) { console.error(`[zip] ${e.message}`); process.exit(1); }
const flavor = fl.flavor;
const lite = argv.includes('--lite');
if (lite && flavor !== 'public') { console.error('[zip] --lite is for the public build only'); process.exit(1); }
if (process.platform !== 'win32') { console.error('[zip] Windows only for now (zips release/<flavor>/win-unpacked)'); process.exit(1); }

const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const productName = fl.productName;
const outDir = path.join(root, 'release', flavor);
const unpacked = path.join(outDir, 'win-unpacked');
const mediaDir = path.join(outDir, 'media');
const zipPath = path.join(outDir, lite ? `GGXR-Test-Kit-Lite-${pkg.version}.zip` : `${productName} ${pkg.version}.zip`);
const fail = (msg) => { console.error(`[zip] ${msg}`); process.exit(1); };

if (!existsSync(path.join(unpacked, `${productName}.exe`))) fail(`no ${productName}.exe in ${path.relative(root, unpacked)}; run the dist first`);

function find7z() {
  const c = [process.env.SEVENZIP, 'C:\\Program Files\\7-Zip\\7z.exe', 'C:\\Program Files (x86)\\7-Zip\\7z.exe'].filter(Boolean);
  for (const p of c) if (existsSync(p)) return p;
  const r = spawnSync('where', ['7z'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : null;
}
const sevenZip = find7z();
if (!sevenZip) fail('7-Zip not found (install it or set SEVENZIP=<path to 7z.exe>)');

const run7z = (args, cwd) => {
  const r = spawnSync(sevenZip, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) fail(`7z ${args[0]} failed (exit ${r.status})`);
  return r.stdout;
};

if (flavor === 'public') {
  // app files too (win-unpacked): no blocked file by name or hash (text is not scanned inside the asar)
  const bu = auditBlockedTree(unpacked, { text: false });
  bu.errors.forEach((e) => console.error(`  FAIL ${e}`));
  if (!bu.ok) fail('blocked media in win-unpacked');
}
if (flavor === 'public' && !lite) {
  for (const n of ['local', 'private']) if (existsSync(path.join(mediaDir, 'packs', n))) fail(`release/public/media/packs/${n} exists; refusing to zip a public build next to a local-media pack`);
  if (existsSync(path.join(mediaDir, 'packs', 'public'))) {
    // Audit the copy that goes into the zip (root = the release media folder), against the repo's ledger and source lists.
    const repoMedia = path.join(root, 'media');
    const r = audit({
      flavor: 'public', root: mediaDir, requireSha256: true,
      ledger: path.join(repoMedia, 'LICENSES.json'),
      publicSources: path.join(repoMedia, 'public-sources.json'),
      sourcesFile: path.join(repoMedia, 'sources.json'),
    });
    r.errors.forEach((e) => console.error(`  FAIL ${e}`));
    if (!r.ok) fail('licence audit failed on release/public/media');
    if (r.checked === 0) fail('licence audit checked 0 files in release/public/media/packs/public');
    const bm = auditBlockedTree(mediaDir);
    bm.errors.forEach((e) => console.error(`  FAIL ${e}`));
    if (!bm.ok) fail('blocked media in release/public/media');
    console.log(`[zip] licence audit on the zipped pack: ${r.checked} file(s), PASS`);
  }
}

rmSync(zipPath, { force: true });
const t0 = Date.now();
console.log(`[zip] ${path.relative(root, zipPath)}: app (${lite ? 'max' : 'fast'} deflate)`);
// The Lite zip is app only, so it gets full compression (smaller download); the Full zip favours speed.
run7z(['a', '-tzip', lite ? '-mx=9' : '-mx=1', '-mmt=on', '-bso0', '-bsp0', zipPath, '.\\*'], unpacked);
// portable.flag tells the app it runs from the zip: data goes to <exe dir>\data (app/portable.ts).
// It is added to the zip only, so win-unpacked and the Setup installer keep the usual AppData locations.
const flagDir = mkdtempSync(path.join(os.tmpdir(), 'ggxr-flag-'));
writeFileSync(path.join(flagDir, 'portable.flag'), 'GGXR Test Kit zip build: settings, scorecards and reports are kept in the data folder next to this file.\r\n');
run7z(['a', '-tzip', '-mx=1', '-bso0', '-bsp0', zipPath, 'portable.flag'], flagDir);
rmSync(flagDir, { recursive: true, force: true });
if (lite) {
  console.log('[zip] Lite: no media (the app offers the download on first run)');
} else if (existsSync(mediaDir)) {
  console.log('[zip] media (stored)');
  run7z(['a', '-tzip', '-mx=0', '-bso0', '-bsp0', zipPath, 'media'], outDir);
} else {
  console.log('[zip] no media folder next to the build; zipped the app only');
}

// Check the listing (slt = one "Path = ..." line per entry).
const listing = run7z(['l', '-slt', '-ba', zipPath], outDir);
const names = listing.split(/\r?\n/).filter((l) => l.startsWith('Path = ')).map((l) => l.slice(7).replace(/\\/g, '/'));
if (!names.includes(`${productName}.exe`)) fail(`zip has no ${productName}.exe at its root`);
if (!names.includes('portable.flag')) fail('zip has no portable.flag at its root');
if (names.some((n) => n === 'data' || n.startsWith('data/'))) fail('zip contains a data/ folder (user data must never be zipped)');
if (lite && names.some((n) => n === 'media' || n.startsWith('media/'))) fail('the Lite zip contains media');
if (!lite && existsSync(mediaDir) && !names.some((n) => n.startsWith(`media/packs/${flavor}/manifest.json`))) fail(`zip has no media/packs/${flavor}/manifest.json`);
if (flavor === 'public') {
  const bad = names.filter((n) => {
    const l = n.toLowerCase();
    return l.includes('packs/private') || l.includes('packs/local') || findPrivateMarker(n, 'name') !== null || blockedName(n) !== null;
  });
  if (bad.length) { bad.slice(0, 20).forEach((b) => console.error(`  local-media name in zip: ${b}`)); fail(`${bad.length} local-media entr(ies) in the public zip`); }
  console.log(`[zip] public listing check: ${names.length} entries, no packs/local or packs/private path, no marker`);
}
const mb = (statSync(zipPath).size / 1048576).toFixed(1);
console.log(`[zip] done: ${zipPath} (${mb} MB, ${names.length} entries, ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
