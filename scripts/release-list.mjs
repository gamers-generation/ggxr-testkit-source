// SPDX-License-Identifier: GPL-3.0-only
// Proposed public release file list: node scripts/release-list.mjs
// Stages the public build's release files under release/github/stage-v<version>/ with the dashed names GitHub keeps
// (GitHub turns spaces in asset names into dots, and latest.yml points at the dashed installer name), hashes them, and
// writes release/github/PUBLIC_RELEASE_FILES.md. Nothing is uploaded: Kenzo approves the list first.
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const dist = JSON.parse(readFileSync(path.join(root, 'dist.config.json'), 'utf8'));
const v = pkg.version;
const out = path.join(root, 'release', 'public');
const stage = path.join(root, 'release', 'github', `stage-v${v}`);

/** Built name -> uploaded name, in the order the release page should list them. */
export const releaseFiles = (version) => [
  { built: `GGXR Test Kit ${version}.zip`, name: `GGXR-Test-Kit-${version}.zip`, need: 'required', note: 'Full: portable zip with the media pack inside' },
  { built: `GGXR-Test-Kit-Lite-${version}.zip`, name: `GGXR-Test-Kit-Lite-${version}.zip`, need: 'optional', note: 'Lite zip: no media, offers the pack download on first run' },
  { built: `GGXR-Test-Kit-Lite-${version}.exe`, name: `GGXR-Test-Kit-Lite-${version}.exe`, need: 'optional', note: 'Lite single exe: no media, data folder next to the exe' },
  { built: `GGXR Test Kit Setup ${version}.exe`, name: `GGXR-Test-Kit-Setup-${version}.exe`, need: 'optional', note: 'installer, for automatic updates' },
  { built: `GGXR Test Kit Setup ${version}.exe.blockmap`, name: `GGXR-Test-Kit-Setup-${version}.exe.blockmap`, need: 'optional', note: 'goes with the installer' },
  { built: 'latest.yml', name: 'latest.yml', need: 'optional', note: 'goes with the installer (update feed)' },
  { built: `../android/GGXR-Test-Kit-${version}.apk`, name: `GGXR-Test-Kit-${version}.apk`, need: 'optional', note: 'Android APK, release key (the only .apk asset, so Obtainium matches it)' },
];

const sha256 = (f) => new Promise((res, rej) => {
  const h = createHash('sha256');
  createReadStream(f).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

async function main() {
  const files = releaseFiles(v);
  const missing = files.filter((f) => !existsSync(path.join(out, f.built)));
  if (missing.some((f) => f.need === 'required')) {
    console.error(`[release-list] missing required file(s) in release/public: ${missing.filter((f) => f.need === 'required').map((f) => f.built).join(', ')}`);
    process.exit(1);
  }
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  const rows = [];
  for (const f of files) {
    const src = path.join(out, f.built);
    if (!existsSync(src)) { console.log(`[release-list] not built, left out: ${f.built}`); continue; }
    const dst = path.join(stage, f.name);
    // latest.yml is rewritten in place by every build, so a hard link would change the staged copy too.
    if (f.name === 'latest.yml') copyFileSync(src, dst);
    else try { linkSync(src, dst); } catch { copyFileSync(src, dst); }
    const size = statSync(dst).size;
    rows.push({ ...f, size, hash: await sha256(dst) });
    console.log(`[release-list] ${f.name}  ${mb(size)}`);
  }
  const yml = path.join(stage, 'latest.yml');
  if (existsSync(yml)) {
    const t = readFileSync(yml, 'utf8');
    const want = `GGXR-Test-Kit-Setup-${v}.exe`;
    if (!t.includes(`url: ${want}`) || !t.includes(`version: ${v}`)) { console.error(`[release-list] latest.yml does not point at ${want} ${v}`); process.exit(1); }
  }
  const md = [
    `# Public release v${v}: proposed files`,
    '',
    `Made ${new Date().toISOString()}. **Nothing has been uploaded.** Kenzo approves this list before any public upload. The local-media build and its media never go to GitHub.`,
    '',
    `Staged with their upload names in \`release/github/stage-v${v}/\`. Upload them under exactly these names (dashes, no spaces).`,
    '',
    `## ${dist.owner}/${dist.appRepo}, release \`v${v}\``,
    '',
    '| File | Size | Bytes | SHA-256 | Need | Note |',
    '|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.name} | ${mb(r.size)} | ${r.size} | ${r.hash} | ${r.need} | ${r.note} |`),
    '',
    `Media pack: the Lite builds download the \`pack-public-${dist.publicPack.version}\` release from ${dist.owner}/${dist.packsRepo}. It must be public there before this release; if it is not up yet, publish it first.`,
    '',
    '## Public source (GPL)',
    '',
    `Push the matching public source before the binaries go up: export this commit's public tree (everything outside private/) into the public checkout, scan it (\`node scripts/public-tree.mjs scan <dir>\` must report 0 findings), push it to ${dist.owner}/ggxr-testkit-source and tag it \`v${v}\` there. Then merge public/main back into the private repo (see private/SYNC.md).`,
    '',
    '## Previous release page',
    '',
    `\`node scripts/release-pages.mjs banner\` writes the "Old version" banner for the current latest release to release/github/old-notes/ (before and after copies). Paste the after copy into that page only once v${v} is public. \`node scripts/release-pages.mjs check\` must then report that every release page names only files it has.`,
    '',
  ].join('\n');
  writeFileSync(path.join(root, 'release', 'github', 'PUBLIC_RELEASE_FILES.md'), md);
  console.log(`[release-list] wrote release/github/PUBLIC_RELEASE_FILES.md (${rows.length} files)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
