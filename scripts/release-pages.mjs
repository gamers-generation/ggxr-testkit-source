// SPDX-License-Identifier: GPL-3.0-only
// Release page upkeep. Reads GitHub, writes only files under release/github/; it never edits a release page.
//   node scripts/release-pages.mjs check          every release page on the app and packs repos names only files it still has
//   node scripts/release-pages.mjs banner [tag]   writes old-notes/<tag>.before.md and .after.md with the "Old version" banner
//                                                 (default tag: the current latest release, i.e. the one the new release replaces)
// It also checks the prepared notes for this version (release/github/notes-v<version>.md) against the staged files.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Release file names a page mentions: app builds, APKs, update feeds and pack assets written as `name`. */
export function namedFiles(body) {
  const out = new Set();
  // Both names: releases up to 0.2.0 used "GGXR Test Kit". Versioned build names only: "HPDL.exe" inside a zip is not a release file.
  for (const m of body.matchAll(/(?:HPDL|GGXR[- ]Test[- ]Kit)[- ](?:[A-Za-z]+[- ])*\d+\.\d+\.\d+(?:-[\w.]+)?\.(?:zip|exe|apk)(?:\.blockmap)?(?![\w.])/g)) out.add(m[0].replace(/ /g, '-'));
  for (const m of body.matchAll(/`([\w.-]+\.(?:yml|json|zip|exe|apk|blockmap|opus|m4a|mp4|webm|mkv))`/g)) out.add(m[1]);
  return [...out];
}

/** Names on the page that are not among the release's assets. Names in a quoted banner block are ignored. */
export function missingFiles(body, assets) {
  const text = body.split(/\r?\n/).filter((l) => !l.startsWith('>')).join('\n');
  const have = new Set(assets);
  return namedFiles(text).filter((n) => !have.has(n));
}

export const BANNER_MARK = '> **Old version.**';

/** The page with the banner on top (once). `gone` lists what the release no longer has, in plain words. */
export function addBanner(body, latestUrl, gone = '') {
  if (body.startsWith(BANNER_MARK)) return body;
  const lines = [`${BANNER_MARK} Use the [latest release](${latestUrl}) instead.`];
  if (gone) lines.push(`> ${gone}`);
  return `${lines.join('\n')}\n\n${body}`;
}

const gh = (args) => JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 << 20 }));
const releases = (repo) => gh(['--paginate', `repos/${repo}/releases?per_page=100`]);

function check(dist, version) {
  let bad = 0;
  for (const repo of [`${dist.owner}/${dist.appRepo}`, `${dist.owner}/${dist.packsRepo}`]) {
    for (const r of releases(repo)) {
      const miss = missingFiles(r.body || '', r.assets.map((a) => a.name));
      if (miss.length) { bad++; console.log(`[release-pages] ${repo} ${r.tag_name}${r.draft ? ' (draft)' : ''} names files it does not have: ${miss.join(', ')}`); }
    }
  }
  const notes = path.join(root, 'release', 'github', `notes-v${version}.md`);
  const stage = path.join(root, 'release', 'github', `stage-v${version}`);
  if (existsSync(notes) && existsSync(stage)) {
    const miss = missingFiles(readFileSync(notes, 'utf8'), readdirSync(stage));
    if (miss.length) { bad++; console.log(`[release-pages] notes-v${version}.md names files that are not staged: ${miss.join(', ')}`); }
    else console.log(`[release-pages] notes-v${version}.md: every named file is staged`);
  } else console.log(`[release-pages] notes-v${version}.md or stage-v${version} not there yet, skipped`);
  console.log(bad ? `[release-pages] ${bad} page(s) to fix` : '[release-pages] every release page names only files it has');
  return bad;
}

function banner(dist, tag) {
  const repo = `${dist.owner}/${dist.appRepo}`;
  const t = tag || gh([`repos/${repo}/releases/latest`]).tag_name;
  const r = gh([`repos/${repo}/releases/tags/${t}`]);
  const dir = path.join(root, 'release', 'github', 'old-notes');
  mkdirSync(dir, { recursive: true });
  const before = r.body || '';
  const after = addBanner(before, `https://github.com/${repo}/releases/latest`);
  writeFileSync(path.join(dir, `${t}.before.md`), before);
  writeFileSync(path.join(dir, `${t}.after.md`), after);
  console.log(`[release-pages] wrote old-notes/${t}.before.md and ${t}.after.md${after === before ? ' (banner already there)' : ''}. Publish the new release first, then paste ${t}.after.md into the ${t} page.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = JSON.parse(readFileSync(path.join(root, 'dist.config.json'), 'utf8'));
  const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'check') process.exit(check(dist, version) ? 1 : 0);
  else if (cmd === 'banner') banner(dist, arg);
  else { console.error('usage: node scripts/release-pages.mjs check | banner [tag]'); process.exit(2); }
}
