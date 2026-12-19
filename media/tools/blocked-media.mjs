// SPDX-License-Identifier: GPL-3.0-only
// Media that must never ship in a public output (public pack, APK media, exported public tree, pack release).
// The entries are hashes only, so this public file does not name the track:
//   ids      SHA-256 (salted) of the lower-case first dot-segment of an item id or file name, e.g. "<id>.opus" -> hash of "<id>"
//   phrases  SHA-256 (salted) of 3-word windows of a title (lower case, letters and digits only)
//   files    SHA-256 of the bytes of every known encoding (and of the original source)
// Reason: the licence of that track is unknown, so it may live in the local-media build only (private/media).
// A public build refuses it by item id, by file name, by title and by content hash.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SALT = 'ggxr-blocked-media:v1:';
const saltedHash = (s) => crypto.createHash('sha256').update(SALT + s).digest('hex');

export const BLOCKED = {
  ids: ['88a1d2cf9b49821ccfeca1dafaf190bbc155c6615cc435513cfdd256d865b1ba'],
  phrases: [
    'ea82c16cbd8209eb6f603e2eb25a87f805696d18a432821f0e0be7b2bfbe8dfa',
    'ed3a34bb9fe56ea00a4c519f195770fa5f52f2710a1fe4fd91d1c9ed967f561a',
  ],
  files: [
    '7469317ee47d5124b3f06477a72edbee218e2632b49ea7910c844ae402149971', // original (m4a, AAC copy of the source audio)
    '58aab2ea484ef0f9379e1aea94423e7b35df19e671162d67f523905b99d3ba01', // Opus 160k
    '9a28d05ad29f9f88b0f6638f4504dae7967f45873ecdaba37e9c8d93b8165638', // the source video it came from
  ],
};

/** Hash of an id / name token as the lists store it (exported so tests can build their own lists). */
export const tokenHash = (token) => saltedHash(String(token).toLowerCase().split('.')[0]);
export const phraseHash = (phrase) => saltedHash(wordsOf(phrase).join(' '));

export function wordsOf(text) {
  return String(text).normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * Returns the name that matches (a path segment or an `__`-joined release asset piece), or null.
 * `rel` can be an item id, a file name or a pack-relative path.
 */
export function blockedName(rel, lists = BLOCKED) {
  const ids = new Set(lists.ids);
  for (const seg of String(rel).split(/[\\/]|__/)) {
    if (seg && ids.has(tokenHash(seg))) return seg;
  }
  return blockedPhrase(rel, lists);
}

/** Returns the title phrase found in `text` (3-word windows), or null. */
export function blockedPhrase(text, lists = BLOCKED) {
  const ph = new Set(lists.phrases);
  const ws = wordsOf(text);
  for (let i = 0; i + 3 <= ws.length; i++) {
    const w = ws.slice(i, i + 3).join(' ');
    if (ph.has(saltedHash(w))) return '<blocked title>';
  }
  return null;
}

/** Text content scan: id-like tokens (letters, digits, - _ .) and title windows. */
export function blockedInText(text, lists = BLOCKED) {
  const ids = new Set(lists.ids);
  for (const m of String(text).matchAll(/[A-Za-z0-9_.-]{4,120}/g)) {
    if (ids.has(tokenHash(m[0]))) return m[0];
  }
  return blockedPhrase(text, lists);
}

export function sha256File(file) {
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

export const isBlockedHash = (hex, lists = BLOCKED) => lists.files.includes(String(hex).toLowerCase());

const TEXT_EXT = new Set(['.json', '.md', '.txt', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.html', '.css', '.svg', '.py', '.yml', '.yaml', '.toml', '.xml', '.csv']);

function walkAll(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '.git' && e.name !== 'node_modules') walkAll(p, out); } else if (e.isFile()) out.push(p);
  }
  return out;
}

/**
 * Scans every file under `dir`: names, content hash (by size-agnostic SHA-256 of every file) and, for small text files,
 * ids and titles. Pack archives are covered because split parts are named after the file and whole files are hashed.
 * Returns an array of error strings.
 */
export function scanTreeForBlocked(dir, { lists = BLOCKED, text = true, maxText = 8 * 1024 * 1024 } = {}) {
  const errors = [];
  for (const f of walkAll(dir)) {
    const rel = path.relative(dir, f).split(path.sep).join('/');
    const nm = blockedName(rel, lists);
    if (nm) errors.push(`${rel}: name matches a blocked media item`);
    const h = sha256File(f);
    if (isBlockedHash(h, lists)) errors.push(`${rel}: content hash matches a blocked media file (sha256 ${h})`);
    if (text && TEXT_EXT.has(path.extname(f).toLowerCase()) && fs.statSync(f).size <= maxText) {
      const hit = blockedInText(fs.readFileSync(f, 'utf8'), lists);
      if (hit) errors.push(`${rel}: text names a blocked media item (${hit})`);
    }
  }
  return errors;
}

/** Blocked checks for a pack manifest: item id, title and variant file names. */
export function blockedInManifest(manifest, lists = BLOCKED) {
  const errors = [];
  for (const it of manifest?.items ?? []) {
    if (it.id && blockedName(it.id, lists)) errors.push(`manifest item ${it.id}: blocked media item (id)`);
    else if (it.title && blockedPhrase(it.title, lists)) errors.push(`manifest item ${it.id}: blocked media item (title)`);
    for (const v of it.variants ?? []) if (v.file && blockedName(v.file, lists)) errors.push(`manifest item ${it.id}: file ${v.file} is a blocked media file`);
  }
  return errors;
}
