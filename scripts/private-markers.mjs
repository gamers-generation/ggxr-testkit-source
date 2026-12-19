// SPDX-License-Identifier: GPL-3.0-only
// Private-marker check shared by the public scan, the zip check and the licence audit.
// The words themselves are not in the public tree: scripts/private-markers.json holds only SHA-256 hashes of
// normalised 1- to 3-word phrases. The readable list lives in the local overlay folder (private/markers.txt).
//   node scripts/private-markers.mjs --update   rebuilds the hash file from private/markers.txt
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HASH_FILE = path.join(ROOT, 'scripts', 'private-markers.json');
const SOURCE_FILE = path.join(ROOT, 'private', 'markers.txt');
const SALT = 'ggxr-private-marker:v1:';
const MAX_WORDS = 3;

const sha = (s) => createHash('sha256').update(SALT + s).digest('hex');

/** Words of a text: letters and digits in any script; everything else separates. Keeps case. */
export function words(text) {
  return String(text).normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function phrases(ws) {
  const out = [];
  for (let i = 0; i < ws.length; i++) for (let n = 1; n <= MAX_WORDS && i + n <= ws.length; n++) out.push(ws.slice(i, i + n).join(' '));
  return out;
}

let cached = null;
function load(file = HASH_FILE) {
  if (cached && cached.file === file) return cached;
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  cached = { file, ci: new Set(j.ci), csText: new Set(j.csText), csName: new Set(j.csName) };
  return cached;
}

/**
 * Returns the matching phrase (as it appears in `text`) or null.
 * mode 'name': file and entry names, any case. mode 'text': file contents; `cs` markers need their exact case.
 */
export function findPrivateMarker(text, mode = 'text', hashFile) {
  const m = load(hashFile);
  for (const p of phrases(words(text))) {
    const low = p.toLowerCase();
    if (m.ci.has(sha(low))) return p;
    if (mode === 'name' ? m.csName.has(sha(low)) : m.csText.has(sha(p))) return p;
  }
  return null;
}

/** Builds the hash file content from the readable list (local overlay folder only). */
export function buildHashes(sourceText) {
  const ci = new Set(), csText = new Set(), csName = new Set();
  for (const raw of sourceText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(ci|cs)\s+(.+)$/.exec(line);
    if (!m) throw new Error(`bad marker line: ${line}`);
    const ws = words(m[2]);
    if (ws.length === 0 || ws.length > MAX_WORDS) throw new Error(`marker must be 1 to ${MAX_WORDS} words: ${line}`);
    const p = ws.join(' ');
    if (m[1] === 'ci') ci.add(sha(p.toLowerCase()));
    else { csText.add(sha(p)); csName.add(sha(p.toLowerCase())); }
  }
  const sort = (s) => [...s].sort();
  return { note: 'SHA-256 of salted, normalised private phrases. Source: private/markers.txt (private overlay). Rebuild: node scripts/private-markers.mjs --update', ci: sort(ci), csText: sort(csText), csName: sort(csName) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--update')) {
  if (!fs.existsSync(SOURCE_FILE)) { console.error('private/markers.txt is not here (it lives in the local overlay folder only)'); process.exit(1); }
  const out = buildHashes(fs.readFileSync(SOURCE_FILE, 'utf8'));
  fs.writeFileSync(HASH_FILE, JSON.stringify(out, null, 2) + '\n');
  console.log(`wrote ${path.relative(ROOT, HASH_FILE)}: ${out.ci.length} ci, ${out.csText.length} cs`);
}
