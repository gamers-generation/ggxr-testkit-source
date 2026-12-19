// SPDX-License-Identifier: GPL-3.0-only
// Package with electron-builder. node scripts/dist.mjs [--flavor local|public]  (private is an alias of local)
// Never uploads: electron-builder runs with --publish never (the publish config only feeds app-update.yml).
// Builds first (public builds run the licence audit), then calls electron-builder for the current OS.
// Media packs are NOT embedded in the installers: media/packs/<flavor> is mirrored next to the output instead,
// to release/<flavor>/media/packs/<flavor> (the portable exe finds it through PORTABLE_EXECUTABLE_DIR).
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mirrorDir } from './mirror.mjs';
import { audit, auditBlockedTree } from '../media/tools/license-audit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const i = argv.indexOf('--flavor');
let fl;
try { fl = createRequire(import.meta.url)('./flavor.cjs').resolveFlavor(i >= 0 ? argv[i + 1] : process.env.GGXR_FLAVOR); } catch (e) { console.error(`[dist] ${e.message}`); process.exit(1); }
const flavor = fl.flavor;
process.env.GGXR_FLAVOR = flavor;

const buildArgs = [path.join(root, 'scripts', 'build.mjs'), '--flavor', flavor];
if (flavor === 'public') buildArgs.push('--audit');
let r = spawnSync(process.execPath, buildArgs, { stdio: 'inherit', cwd: root });
if (r.status !== 0) process.exit(r.status || 1);

const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
const platformFlag = process.platform === 'win32' ? '--win' : process.platform === 'linux' ? '--linux' : '--mac';
r = spawnSync(process.execPath, [cli, '--config', 'electron-builder.config.cjs', platformFlag, '--publish', 'never'], { stdio: 'inherit', cwd: root, env: process.env });
if (r.status !== 0) process.exit(r.status ?? 1);

// Only the matching flavour's pack is ever copied (a public dist never touches the local pack folder).
// The packs to mirror come from the flavour (the local overlay's flavor.json lists them for the local-media build); the public dist mirrors public only.
const packs = fl.packs;
for (const name of packs) {
  // The local pack's folder is media/packs/local; a legacy media/packs/private folder is used when there is no local one.
  const srcNames = name === 'local' ? ['local', 'private'] : [name];
  const packSrc = path.join(root, 'media', 'packs', srcNames.find((n) => existsSync(path.join(root, 'media', 'packs', n))) ?? name);
  if (!existsSync(packSrc)) {
    console.log(`[dist] no media pack at media/packs/${name}; nothing copied (the app runs without it)`);
    continue;
  }
  const packDest = path.join(root, 'release', flavor, 'media', 'packs', name);
  console.log(`[dist] mirroring ${path.relative(root, packSrc).replace(/\\/g, '/')} -> ${path.relative(root, packDest)}`);
  const s = mirrorDir(packSrc, packDest);
  // The credits screen reads LICENSES.json from the pack folder; copy the ledger in if the pipeline did not.
  const ledger = path.join(root, 'media', 'LICENSES.json');
  if (existsSync(ledger) && !existsSync(path.join(packDest, 'LICENSES.json'))) copyFileSync(ledger, path.join(packDest, 'LICENSES.json'));
  console.log(`[dist] media/${name}: ${s.copied} copied, ${s.skipped} unchanged, ${s.removed} removed`);
}
// Public dist: audit the copy that was mirrored next to the build (what the zip and the pack release will contain),
// with the blocked-media rules over the whole mirrored media folder.
if (flavor === 'public') {
  const mediaOut = path.join(root, 'release', flavor, 'media');
  if (existsSync(path.join(mediaOut, 'packs', 'public'))) {
    const repoMedia = path.join(root, 'media');
    const a = audit({
      flavor: 'public', root: mediaOut, requireSha256: true,
      ledger: path.join(repoMedia, 'LICENSES.json'),
      publicSources: path.join(repoMedia, 'public-sources.json'),
      sourcesFile: path.join(repoMedia, 'sources.json'),
    });
    const b = auditBlockedTree(mediaOut);
    const errs = [...a.errors, ...b.errors];
    errs.forEach((e) => console.error(`  FAIL ${e}`));
    if (errs.length || a.checked === 0) { console.error('[dist] licence audit failed on the mirrored public media'); process.exit(1); }
    console.log(`[dist] licence audit on the mirrored public pack: ${a.checked} file(s), blocked-media scan ${b.checked} file(s), PASS`);
  }
}
process.exit(0);
