#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Builds a release folder for a media pack: one asset per file (or per part), plus pack-manifest.json
// (PackReleaseManifest in core/types.ts). It never uploads anything.
//   node media/tools/pack-release.mjs --pack public|private [--version 2026.12.01] [--src media/packs/<pack>]
//        [--out release/packs] [--part-max <bytes>]
// Public packs are licence-audited first (same call as scripts/zip.mjs) and refused on any failure.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findPrivateMarker } from '../../scripts/private-markers.mjs';
import { audit, auditBlockedTree } from './license-audit.mjs';
import { BLOCKED, isBlockedHash } from './blocked-media.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MEDIA = path.resolve(HERE, '..');
const REPO = path.resolve(MEDIA, '..');
export const PACK_PART_MAX = 1_900_000_000; // mirrors core/types.ts
export const PACK_MANIFEST_ASSET = 'pack-manifest.json';
const JUNK = new Set(['thumbs.db', 'desktop.ini', '.ds_store']);
const CHUNK = 4 * 1024 * 1024;

/** Same rule as isSafeRelPath in app/media-pack.ts. */
export function isSafeRelPath(p) {
  if (typeof p !== 'string' || !p.trim() || p.includes('\0')) return false;
  if (/^[a-zA-Z]:/.test(p) || p.startsWith('/') || p.startsWith('\\')) return false;
  return !p.split(/[\\/]/).some((s) => s === '..' || s === '');
}

export function isJunk(name) {
  const l = name.toLowerCase();
  return JUNK.has(l) || l.endsWith('.partial');
}

/** All files under dir as pack-relative forward-slash paths, sorted. */
export function walkPack(dir) {
  const out = [];
  const rec = (d, prefix) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (isJunk(e.name)) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) rec(path.join(d, e.name), rel);
      else if (e.isFile()) out.push(rel);
    }
  };
  rec(dir, '');
  return out.sort();
}

/** Flat GitHub-safe base name for a pack-relative path (no collision handling). */
export function baseAssetName(rel) {
  return rel.replace(/\//g, '__').replace(/[^A-Za-z0-9._-]/g, '_');
}

export function partName(asset, index) {
  return `${asset}.part${String(index + 1).padStart(3, '0')}`;
}

/** Byte ranges for a file of `size` bytes. One range when size <= partMax. */
export function planParts(size, partMax = PACK_PART_MAX) {
  if (!(partMax > 0)) throw new Error('partMax must be positive');
  if (size <= partMax) return [{ index: 0, offset: 0, length: size }];
  const out = [];
  for (let off = 0, i = 0; off < size; off += partMax, i++) out.push({ index: i, offset: off, length: Math.min(partMax, size - off) });
  return out;
}

/**
 * Unique asset name for rel. `used` is a Set of asset names already taken (mutated).
 * Split files reserve every part name; a collision appends -2, -3, ... to the base name.
 */
export function assetNameFor(rel, used, nParts = 1) {
  const base = baseAssetName(rel);
  const names = (a) => (nParts > 1 ? Array.from({ length: nParts }, (_, i) => partName(a, i)) : [a]);
  for (let n = 1; ; n++) {
    const a = n === 1 ? base : `${base}-${n}`;
    const ns = names(a);
    if (ns.every((x) => !used.has(x))) { ns.forEach((x) => used.add(x)); return a; }
  }
}

function hashRange(fd, offset, length) {
  const h = crypto.createHash('sha256');
  const buf = Buffer.allocUnsafe(Math.min(CHUNK, Math.max(length, 1)));
  let done = 0;
  while (done < length) {
    const n = fs.readSync(fd, buf, 0, Math.min(buf.length, length - done), offset + done);
    if (n <= 0) throw new Error('unexpected end of file while hashing');
    h.update(buf.subarray(0, n));
    done += n;
  }
  return h.digest('hex');
}

const norm = (p) => path.resolve(p).split(path.sep).join('/').toLowerCase();

/** Throws when a public release must be refused for naming reasons. */
export function checkPublicNames(srcDir, rels, markerFn = findPrivateMarker) {
  if (/(^|\/)packs\/private(\/|$)/.test(norm(srcDir))) throw new Error(`refusing a public release from a private pack path (${srcDir})`);
  for (const rel of rels) {
    const m = markerFn(rel, 'name');
    if (m) throw new Error(`refusing public release: "${rel}" contains private marker "${m}"`);
  }
}

/** Runs the licence audit as scripts/zip.mjs does. `auditFn` and `auditRoot` can be injected for tests. */
export function runPublicAudit(srcDir, { auditFn = audit, auditRoot, ledger, publicSources, sourcesFile, markerFn } = {}) {
  let root = auditRoot;
  if (!root) {
    const s = path.resolve(srcDir);
    if (path.basename(s) !== 'public' || path.basename(path.dirname(s)) !== 'packs') {
      throw new Error(`cannot find the audit root for ${srcDir}: expected <root>/packs/public`);
    }
    root = path.dirname(path.dirname(s));
  }
  const r = auditFn({
    flavor: 'public', root, requireSha256: true,
    ledger: ledger ?? path.join(MEDIA, 'LICENSES.json'),
    publicSources: publicSources ?? path.join(MEDIA, 'public-sources.json'),
    sourcesFile: sourcesFile ?? path.join(MEDIA, 'sources.json'),
    ...(markerFn ? { markerFn } : {}),
  });
  if (!r.ok) throw new Error(`licence audit failed:\n${r.errors.map((e) => `  FAIL ${e}`).join('\n')}`);
  if (!r.checked) throw new Error('licence audit checked 0 files; refusing');
  return r;
}

const todayVersion = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
};

/**
 * Build the release folder. Returns { dir, manifest, files, parts, totalBytes, audit }.
 * opts: pack, version, src, out, partMax, auditFn, auditRoot, ledger, publicSources, sourcesFile, markerFn
 */
export function buildRelease(opts) {
  const { pack } = opts;
  if (pack !== 'public' && pack !== 'private') throw new Error('pack must be public or private');
  const version = opts.version ?? todayVersion();
  if (!/^[A-Za-z0-9._-]+$/.test(version)) throw new Error(`bad version "${version}"`);
  const src = path.resolve(opts.src ?? path.join(MEDIA, 'packs', pack));
  const outRoot = path.resolve(opts.out ?? path.join(REPO, 'release', 'packs'));
  const partMax = opts.partMax ?? PACK_PART_MAX;
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error(`pack folder not found: ${src}`);
  if (norm(outRoot).startsWith(norm(src) + '/') || norm(outRoot) === norm(src)) throw new Error('output folder must not be inside the pack folder');

  const rels = walkPack(src);
  if (!rels.length) throw new Error(`no files in ${src}`);
  for (const r of rels) if (!isSafeRelPath(r)) throw new Error(`unsafe path in pack: ${r}`);
  let auditResult = null;
  if (pack === 'public') {
    checkPublicNames(src, rels, opts.markerFn ?? findPrivateMarker);
    auditResult = runPublicAudit(src, opts); // before anything is written
  }

  const dir = path.join(outRoot, `${pack}-${version}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const used = new Set([PACK_MANIFEST_ASSET]);
  const files = [];
  let totalBytes = 0;
  let partCount = 0;
  for (const rel of rels) {
    const full = path.join(src, ...rel.split('/'));
    const size = fs.statSync(full).size;
    const plan = planParts(size, partMax);
    const asset = assetNameFor(rel, used, plan.length);
    const fd = fs.openSync(full, 'r');
    let whole;
    const parts = [];
    try {
      if (plan.length === 1) {
        whole = hashRange(fd, 0, size);
        const dest = path.join(dir, asset);
        try { fs.linkSync(full, dest); } catch { fs.copyFileSync(full, dest); }
        parts.push({ asset, size, sha256: whole });
      } else {
        const h = crypto.createHash('sha256');
        const buf = Buffer.allocUnsafe(CHUNK);
        // one pass: write each part and feed the whole-file hash
        for (const p of plan) {
          const name = partName(asset, p.index);
          const ph = crypto.createHash('sha256');
          const out = fs.openSync(path.join(dir, name), 'w');
          try {
            let done = 0;
            while (done < p.length) {
              const n = fs.readSync(fd, buf, 0, Math.min(buf.length, p.length - done), p.offset + done);
              if (n <= 0) throw new Error(`unexpected end of file: ${rel}`);
              ph.update(buf.subarray(0, n));
              h.update(buf.subarray(0, n));
              fs.writeSync(out, buf, 0, n);
              done += n;
            }
          } finally {
            fs.closeSync(out);
          }
          parts.push({ asset: name, size: p.length, sha256: ph.digest('hex') });
        }
        whole = h.digest('hex');
      }
    } finally {
      fs.closeSync(fd);
    }
    files.push({ path: rel, size, sha256: whole, parts });
    totalBytes += size;
    partCount += parts.length;
  }

  const manifest = { schema: 1, pack, version, created: new Date().toISOString(), totalBytes, files };
  fs.writeFileSync(path.join(dir, PACK_MANIFEST_ASSET), JSON.stringify(manifest, null, 2) + '\n');
  if (pack === 'public') {
    // check what was actually written (asset names, split parts, bytes), not only the source folder
    const lists = opts.blocked ?? BLOCKED;
    const bm = auditBlockedTree(dir, { lists });
    // split archives: parts hash differently from the whole file, so the whole-file hashes in pack-manifest.json are checked too
    for (const f of files) if (isBlockedHash(f.sha256, lists)) bm.errors.push(`${f.path}: whole-file sha256 ${f.sha256} is blocked media`);
    bm.ok = bm.errors.length === 0;
    if (!bm.ok) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new Error(`blocked media in the release folder (removed):\n${bm.errors.map((e) => `  FAIL ${e}`).join('\n')}`);
    }
  }
  return { dir, manifest, files: files.length, parts: partCount, totalBytes, audit: auditResult };
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`);
    const k = a.slice(2);
    const v = argv[++i];
    if (v === undefined) throw new Error(`--${k} needs a value`);
    o[k] = v;
  }
  return o;
}

function main() {
  let a;
  try { a = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`[pack-release] ${e.message}`); process.exit(2); }
  if (a.pack !== 'public' && a.pack !== 'private') { console.error('[pack-release] --pack public|private is required'); process.exit(2); }
  if (a.pack === 'private') {
    console.warn('!!! PRIVATE PACK RELEASE: contains licensed/private media. NEVER upload this publicly. !!!');
  }
  try {
    const r = buildRelease({
      pack: a.pack, version: a.version, src: a.src, out: a.out,
      partMax: a['part-max'] ? Number(a['part-max']) : undefined,
    });
    if (r.audit) console.log(`[pack-release] licence audit: ${r.audit.checked} file(s), PASS`);
    console.log(`[pack-release] ${a.pack} ${r.manifest.version}: ${r.files} file(s), ${r.parts} asset(s)/part(s), ${r.totalBytes} bytes`);
    console.log(`[pack-release] output: ${r.dir}`);
  } catch (e) {
    console.error(`[pack-release] ${e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
