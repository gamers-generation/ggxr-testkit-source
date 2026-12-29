#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Licence audit for the public media pack. Exits non-zero on any violation.
//
// Checks (flavor=public):
//  1. every file under packs/public has a ledger entry (source, license, attribution), an allowed licence,
//     and (when the ledger carries a sha256, or --require-sha256 is on) a matching sha256
//  2. no public file is byte-identical to a file in packs/private, unless the ledger flags it
//     the private manifest item that lists it has licenseId generated/owned-by-Kenzo/CC0 and the ledger licence is the same
//     (generated media and Kenzo-owned music deliberately ship in both packs; private MV/demo/trailer/sfx never may)
//  3. every item in packs/public/manifest.json: files exist and are in the ledger, licenseId is allowed (never 'private')
//  4. every public item comes from a public/both source entry (sources.json) or from public-sources.json; generated items
//     need no source. A ledger entry may not name a private source entry, and the overlay's sources.json may only hold
//     pack=private entries (the overlay is never public).
//  5. `shipUnmodifiedOnly` entries are byte-identical to the downloaded original (sha256 from public-sources.json)
//  6. HDR-flagged variants ffprobe as 10-bit, smpte2084, bt2020
//  7. no private-only marker in a file name (scripts/private-markers.mjs, hashed list)
//  8. the public ledger carries no local path (no sourcePath, no drive-letter path)
//  9. blocked media (media/tools/blocked-media.mjs: a track whose licence is unknown) is in no public file, ledger entry,
//     manifest item, public source entry or file name, matched by item id, file name, title and sha256 of its encodings
// 10. a licence that is missing, "unknown" or not on the allowlist fails (files, manifest items and public source entries)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findPrivateMarker } from '../../scripts/private-markers.mjs';
import { loadSources, OVERLAY } from './overlay.mjs';
import { BLOCKED, blockedInManifest, blockedName, isBlockedHash, scanTreeForBlocked } from './blocked-media.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ALLOWED_LICENSES = ['CC0', 'CC-BY-3.0', 'CC-BY-4.0', 'owned-by-Kenzo', 'generated'];
export const SHARED_LICENSES = ['generated', 'owned-by-Kenzo', 'CC0'];

/** Licence ids that mean "we do not know": never allowed in a public output. */
export const UNKNOWN_LICENSES = ['unknown', 'unlicensed', 'unlicenced', 'local', 'private', 'tbd', 'n/a', 'none'];
const licenceProblem = (lic) => {
  if (typeof lic !== 'string' || !lic.trim()) return 'is missing';
  if (UNKNOWN_LICENSES.includes(lic.trim().toLowerCase())) return `is "${lic}" (unknown or local only)`;
  if (!ALLOWED_LICENSES.includes(lic)) return `"${lic}" is not allowed (${ALLOWED_LICENSES.join(', ')})`;
  return null;
};

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile() && e.name !== 'manifest.json') out.push(p);
  }
  return out;
}

export function sha256(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1 << 20);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Default ffprobe: returns { pix_fmt, color_transfer, color_primaries, color_space } of the first video stream. */
export function ffprobeVideo(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'stream=pix_fmt,color_transfer,color_primaries,color_space', '-of', 'json', file], { encoding: 'utf8' });
  if (r.error) throw new Error(`ffprobe not available: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`ffprobe failed: ${r.stderr.trim().slice(0, 200)}`);
  return JSON.parse(r.stdout).streams?.[0] ?? {};
}

const LOCAL_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|mnt|Volumes)\/)/;

export function audit({
  root = path.resolve(HERE, '..'), ledger, flavor = 'public', requireSha256 = false,
  probe = ffprobeVideo, pubDir: pubDirOpt, privDir: privDirOpt, publicSources, sourcesFile, overlaySourcesFile, markerFn = findPrivateMarker, blocked = BLOCKED,
} = {}) {
  if (flavor === 'private') return { ok: true, errors: [], checked: 0, skipped: true, notes: [] };
  ledger = ledger ?? path.join(root, 'LICENSES.json');
  publicSources = publicSources ?? path.join(root, 'public-sources.json');
  sourcesFile = sourcesFile ?? path.join(root, 'sources.json');
  // the overlay sits at <repo>/private/media; only looked up when root is the real media/ folder (tests pass their own)
  overlaySourcesFile = overlaySourcesFile ?? (path.basename(root) === 'media' ? path.join(OVERLAY, 'sources.json') : null);
  const errors = [];
  const notes = [];
  let files = {};
  try {
    files = JSON.parse(fs.readFileSync(ledger, 'utf8')).files ?? {};
  } catch (e) {
    errors.push(`cannot read ledger ${ledger}: ${e.message}`);
  }
  const pubDir = pubDirOpt ?? path.join(root, 'packs', 'public'); // pubDirOpt: audit another tree (media/apk), same rules
  const privDir = privDirOpt ?? path.join(root, 'packs', 'private');
  if (!fs.existsSync(pubDir)) notes.push(`${pubDir} missing: 0 files`);
  const pub = walk(pubDir).filter((f) => path.relative(pubDir, f) !== 'LICENSES.json'); // pack-root copy of the ledger for the Credits screen
  const pubRel = new Map(pub.map((f) => [path.relative(pubDir, f).split(path.sep).join('/'), f]));
  const pubSizes = new Set(pub.map((f) => fs.statSync(f).size));
  // private files that could collide (same size only: avoids hashing multi-GB packs needlessly)
  const privHashes = new Map();
  for (const f of walk(privDir)) if (pubSizes.has(fs.statSync(f).size)) privHashes.set(sha256(f), path.relative(privDir, f).split(path.sep).join('/'));
  const privManifest = readJson(path.join(privDir, 'manifest.json'));
  const privLicOfFile = new Map(); // private-pack file -> licenseId of the manifest item that lists it
  for (const it of privManifest?.items ?? []) for (const v of it.variants ?? []) privLicOfFile.set(v.file, it.licenseId);
  const pubManifest = readJson(path.join(pubDir, 'manifest.json'));
  const pubItemOfFile = new Map();
  for (const it of pubManifest?.items ?? []) for (const v of it.variants ?? []) pubItemOfFile.set(v.file, it);
  const overlay = loadSources({ sourcesFile, overlayFile: overlaySourcesFile });
  const srcById = new Map(overlay.sources.map((s) => [s.id, s]));
  const ps = readJson(publicSources);
  const psItems = new Map();
  for (const e of Array.isArray(ps) ? ps : (ps?.items ?? ps?.sources ?? ps?.files ?? [])) if (e?.id) psItems.set(e.id, e);

  const hashes = new Map();
  for (const [rel, f] of pubRel) {
    const entry = files[rel];
    if (!entry) errors.push(`${rel}: no ledger entry`);
    else {
      for (const k of ['source', 'license', 'attribution'])
        if (typeof entry[k] !== 'string' || !entry[k].trim()) errors.push(`${rel}: ledger entry missing ${k}`);
      if (entry.license && !ALLOWED_LICENSES.includes(entry.license))
        errors.push(`${rel}: licence "${entry.license}" not allowed (${ALLOWED_LICENSES.join(', ')})`);
      else if (!entry.license) errors.push(`${rel}: licence is missing`);
    }
    const hash = sha256(f);
    hashes.set(rel, hash);
    if (entry?.sha256 && entry.sha256.toLowerCase() !== hash) errors.push(`${rel}: sha256 differs from ledger`);
    if (entry && !entry.sha256 && requireSha256) errors.push(`${rel}: ledger entry has no sha256`);
    if (privHashes.has(hash)) {
      const pr = privHashes.get(hash);
      const privLic = privLicOfFile.get(pr);
      // allowed only when the private manifest item for that file is generated / owned-by-Kenzo AND the ledger says the same
      if (!(SHARED_LICENSES.includes(privLic) && entry?.license === privLic)) errors.push(`${rel}: identical to private file ${pr}`);
    }
    const m = markerFn(rel, 'name');
    if (m) errors.push(`${rel}: name contains private-only marker "${m}"`);
    if (blockedName(rel, blocked)) errors.push(`${rel}: file name is blocked media (licence unknown, local-media build only)`);
    if (isBlockedHash(hash, blocked)) errors.push(`${rel}: sha256 ${hash} is blocked media (licence unknown, local-media build only)`);

    // no local paths in the public ledger
    if (entry && 'sourcePath' in entry) errors.push(`${rel}: public ledger entry has a sourcePath (local paths must not be public)`);
    if (entry && typeof entry.source === 'string' && LOCAL_PATH.test(entry.source)) errors.push(`${rel}: ledger source is a local path`);

    // provenance: a non-generated file must come from a public/both source entry or from public-sources.json
    if (entry && entry.license !== 'generated') {
      const sid = entry.sourceId ?? entry.itemId;
      const se = srcById.get(sid) ?? srcById.get(entry.itemId);
      if (se) {
        if (se.pack !== 'public' && se.pack !== 'both') errors.push(`${rel}: comes from source entry "${se.id}" which is pack=${se.pack}, not public`);
      } else if (!psItems.has(sid)) errors.push(`${rel}: no public/both source entry or public-sources.json item "${sid}"`);
    }

    // ship-unmodified: byte-identical to the downloaded original
    if (entry?.shipUnmodifiedOnly) {
      const sid = entry.sourceId ?? entry.itemId;
      const orig = psItems.get(sid);
      if (!orig) errors.push(`${rel}: shipUnmodifiedOnly but no public-sources.json entry "${sid}"`);
      else if (!orig.sha256) errors.push(`${rel}: shipUnmodifiedOnly but public-sources.json "${sid}" has no sha256`);
      else if (orig.sha256.toLowerCase() !== hash) errors.push(`${rel}: shipUnmodifiedOnly file is not byte-identical to the downloaded original (sha256 mismatch)`);
    }
  }
  // the overlay (private/media/sources.json) may only hold private entries
  for (const s of overlay.overlaySources) {
    if (s.pack !== 'private') errors.push(`overlay sources.json: "${s.id}" is pack=${s.pack}; overlay entries must be pack=private`);
  }
  // blocked media and unknown licences in the ledger and in the public source lists
  for (const [rel, e] of Object.entries(files)) {
    for (const k of [rel, e?.itemId, e?.sourceId]) if (k && blockedName(k, blocked)) { errors.push(`ledger entry ${rel}: names blocked media (${k})`); break; }
  }
  for (const s of overlay.sources.filter((x) => !overlay.overlaySources.includes(x))) {
    if (s.pack !== 'public' && s.pack !== 'both') continue;
    if (blockedName(s.id, blocked) || (s.title && blockedName(s.title, blocked))) errors.push(`sources.json: "${s.id}" is blocked media and cannot be pack=${s.pack}`);
    const lp = licenceProblem(s.license);
    if (lp) errors.push(`sources.json: public source "${s.id}": licence ${lp}`);
  }
  // public-sources.json is a catalogue (it also lists candidates that never ship): the blocked rule applies to every entry,
  // the licence rule to the entries that a ledger entry actually points at
  const usedPs = new Set(Object.values(files).flatMap((e) => [e?.sourceId, e?.itemId]).filter(Boolean));
  for (const [id, e] of psItems) {
    if (blockedName(id, blocked) || (e.title && blockedName(e.title, blocked))) errors.push(`public-sources.json: "${id}" is blocked media`);
    if (!usedPs.has(id)) continue;
    const lp = licenceProblem(e.license ?? e.licenseId);
    if (lp) errors.push(`public-sources.json: "${id}": licence ${lp}`);
  }
  // manifest checks
  if (pubManifest) {
    errors.push(...blockedInManifest(pubManifest, blocked));
    for (const it of pubManifest.items ?? []) {
      if (!it.licenseId || it.licenseId === 'private') errors.push(`manifest item ${it.id}: licenseId "${it.licenseId}" is not public`);
      else if (UNKNOWN_LICENSES.includes(String(it.licenseId).toLowerCase())) errors.push(`manifest item ${it.id}: licenseId "${it.licenseId}" is unknown or local only`);
      else if (!ALLOWED_LICENSES.includes(it.licenseId)) errors.push(`manifest item ${it.id}: licenseId "${it.licenseId}" not allowed`);
      for (const v of it.variants ?? []) {
        if (!pubRel.has(v.file)) errors.push(`manifest item ${it.id}: file ${v.file} does not exist in packs/public`);
        else if (!files[v.file]) errors.push(`manifest item ${it.id}: file ${v.file} has no ledger entry`);
        else if (files[v.file].license && it.licenseId && files[v.file].license !== it.licenseId)
          errors.push(`manifest item ${it.id}: licenseId ${it.licenseId} differs from ledger licence ${files[v.file].license} for ${v.file}`);
        if (v.hdr && pubRel.has(v.file)) {
          try {
            const s = probe(pubRel.get(v.file));
            const bad = [];
            if (!/10/.test(s.pix_fmt ?? '')) bad.push(`pix_fmt=${s.pix_fmt}`);
            if (s.color_transfer !== 'smpte2084') bad.push(`color_transfer=${s.color_transfer}`);
            if (s.color_primaries !== 'bt2020') bad.push(`color_primaries=${s.color_primaries}`);
            if (bad.length) errors.push(`${v.file}: flagged hdr but ffprobe says ${bad.join(', ')}`);
          } catch (e) {
            errors.push(`${v.file}: HDR ffprobe check failed: ${e.message}`);
          }
        }
      }
    }
    const inManifest = new Set([...pubItemOfFile.keys()]);
    for (const rel of pubRel.keys()) if (!inManifest.has(rel)) notes.push(`${rel}: in packs/public but not in manifest.json`);
  } else if (pub.length) notes.push('packs/public/manifest.json missing: manifest checks skipped');
  return { ok: errors.length === 0, errors, checked: pub.length, notes };
}

/**
 * Blocked-media check for any tree (an exported public tree, a pack release folder, an APK web bundle, a zip's
 * staging folder): names, sha256 of every file, and ids / titles inside small text files. Returns { ok, errors, checked }.
 */
export function auditBlockedTree(dir, opts = {}) {
  if (!fs.existsSync(dir)) return { ok: false, errors: [`${dir} does not exist`], checked: 0 };
  const errors = scanTreeForBlocked(dir, opts);
  let checked = 0;
  const count = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) count(path.join(d, e.name)); else checked++; } };
  count(dir);
  return { ok: errors.length === 0, errors, checked };
}

function main() {
  const args = process.argv.slice(2);
  const get = (k) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const flavor = get('--flavor');
  if (flavor !== 'public' && flavor !== 'private') {
    console.error('usage: license-audit.mjs --flavor public|private [--root <dir>] [--ledger <file>] [--public-dir <dir>] [--private-dir <dir>] [--no-require-sha256] [--blocked-only]');
    process.exit(2);
  }
  if (flavor === 'private') {
    console.log('private build: audit skipped (private packs never ship publicly)');
    process.exit(0);
  }
  if (args.includes('--blocked-only')) {
    // any tree: only the blocked-media rules (names, ids, titles, content hashes)
    const dir = path.resolve(get('--public-dir') ?? '.');
    const b = auditBlockedTree(dir);
    console.log(`blocked-media check: ${b.checked} file(s) in ${dir}, ${b.errors.length} error(s)`);
    b.errors.forEach((e) => console.error(`  FAIL ${e}`));
    console.log(b.ok ? 'PASS' : 'FAIL');
    process.exit(b.ok ? 0 : 1);
  }
  const r = audit({
    flavor,
    root: get('--root') ? path.resolve(get('--root')) : undefined,
    ledger: get('--ledger') ? path.resolve(get('--ledger')) : undefined,
    pubDir: get('--public-dir') ? path.resolve(get('--public-dir')) : undefined,
    privDir: get('--private-dir') ? path.resolve(get('--private-dir')) : undefined,
    requireSha256: !args.includes('--no-require-sha256'),
  });
  r.notes.forEach((n) => console.log(`note: ${n}`));
  console.log(`license-audit (public): ${r.checked} file(s) checked, ${r.errors.length} error(s)`);
  r.errors.forEach((e) => console.error(`  FAIL ${e}`));
  console.log(r.ok ? 'PASS' : 'FAIL');
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
