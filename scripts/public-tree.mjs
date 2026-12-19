// SPDX-License-Identifier: GPL-3.0-only
// The public tree: every file git tracks (or would track) except the local overlay folder (private/**, never exported).
//   node scripts/public-tree.mjs list                 print the public file list
//   node scripts/public-tree.mjs scan [dir]           scan the public files here (or every file in dir); exit 1 on any finding
//   node scripts/public-tree.mjs export <dest>        copy the public files to <dest> (must not exist), scan the copy,
//                                                     then git init with one commit. Never adds a remote, never pushes.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPrivateMarker } from './private-markers.mjs';
import { BLOCKED, blockedInText, blockedName, isBlockedHash, sha256File } from '../media/tools/blocked-media.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OVERLAY_DIR = 'private';

/** Content rules. Each regex is written so that its own source text does not match it (the scanner scans itself). */
export const RULES = [
  { id: 'local-gg-path', re: /\b[A-Za-z]:[\\/]{1,2}GG(?![A-Za-z0-9_])/ },
  { id: 'user-profile-path', re: /\b[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}(?!(?:Public|you|user|username|name|me|<[^>]*>|%[A-Z]+%)(?:[\\/"'`\s]|$))[^\\/\s"'`]+/i },
  { id: 'source-folder', re: /Reusable[ ]Clips|GGXR[ ]Tests[\\/]/i },
  { id: 'private-state-file', re: /(^|[\\/.\- "'`])private[.]json\b|build-private[.]json/ },
  { id: 'source-path-field', re: /"sourcePath"[ \t]*:/ },
  { id: 'gmail-address', re: /[A-Za-z0-9._%+-]+@gmail[.]com/i },
  { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{20,}/ },
  { id: 'aws-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { id: 'api-key', re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{24,}/ },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
];

const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.mp4', '.mkv', '.webm', '.mov', '.wav', '.opus', '.mp3', '.m4a', '.flac', '.zip', '.7z', '.exe', '.dll', '.node', '.pak', '.bin', '.woff', '.woff2', '.ttf', '.otf', '.pdf', '.pyc']);
const MAX_TEXT = 8 * 1024 * 1024;

function git(args, cwd = ROOT) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

/** Tracked plus untracked-but-not-ignored files, minus the overlay. Paths use forward slashes. */
export function listPublicFiles(root = ROOT) {
  return git(['ls-files', '-co', '--exclude-standard', '-z'], root).split('\0').filter(Boolean)
    .filter((f) => f !== OVERLAY_DIR && !f.startsWith(`${OVERLAY_DIR}/`))
    .filter((f) => fs.existsSync(path.join(root, f)))
    .sort();
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out.sort();
}

function isBinary(rel, buf) {
  if (BINARY_EXT.has(path.extname(rel).toLowerCase())) return true;
  return buf.subarray(0, 8000).includes(0);
}

/** Scans file names and text contents. Returns findings: { file, line?, rule, match }. */
export function scanText(file, text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const r of RULES) { const m = r.re.exec(line); if (m) out.push({ file, line: i + 1, rule: r.id, match: m[0].slice(0, 60) }); }
    const pm = findPrivateMarker(line, 'text');
    if (pm) out.push({ file, line: i + 1, rule: 'private-marker', match: pm });
  });
  return out;
}

/**
 * Blocked media (media/tools/blocked-media.mjs: a track whose licence is unknown, local-media build only):
 * file name, sha256 of the file bytes, and the id or title in text files. `lists` is injectable for tests.
 */
export function scanBlocked(root, rel, text, lists = BLOCKED) {
  const out = [];
  if (blockedName(rel, lists)) out.push({ file: rel, rule: 'blocked-media-name', match: rel });
  const h = sha256File(path.join(root, rel));
  if (isBlockedHash(h, lists)) out.push({ file: rel, rule: 'blocked-media-hash', match: h });
  if (text !== undefined) { const t = blockedInText(text, lists); if (t) out.push({ file: rel, rule: 'blocked-media-text', match: t }); }
  return out;
}

export function scanFiles(root, files, lists = BLOCKED) {
  const findings = [];
  for (const rel of files) {
    if (rel.startsWith(`${OVERLAY_DIR}/`)) findings.push({ file: rel, rule: 'overlay-file', match: rel });
    const nm = findPrivateMarker(rel, 'name');
    if (nm) findings.push({ file: rel, rule: 'private-marker-in-name', match: nm });
    for (const r of RULES) { const m = r.re.exec(rel); if (m) findings.push({ file: rel, rule: `${r.id}-in-name`, match: m[0] }); }
    const full = path.join(root, rel);
    const st = fs.statSync(full);
    if (st.size > MAX_TEXT) { findings.push(...scanBlocked(root, rel, undefined, lists)); continue; }
    const buf = fs.readFileSync(full);
    if (isBinary(rel, buf)) { findings.push(...scanBlocked(root, rel, undefined, lists)); continue; }
    const body = buf.toString('utf8');
    findings.push(...scanBlocked(root, rel, body, lists));
    findings.push(...scanText(rel, body));
  }
  return findings;
}

export function formatFindings(findings) {
  return findings.map((f) => `${f.file}${f.line ? `:${f.line}` : ''}  [${f.rule}]  ${f.match}`).join('\n');
}

export function exportTree(dest, root = ROOT) {
  const abs = path.resolve(dest);
  if (fs.existsSync(abs)) throw new Error(`${abs} already exists; pick a new folder`);
  const rel = path.relative(root, abs);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error('the export folder must be outside the repo');
  const files = listPublicFiles(root);
  for (const f of files) {
    const to = path.join(abs, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(root, f), to);
  }
  const copied = walk(abs);
  const findings = scanFiles(abs, copied);
  if (findings.length) return { dest: abs, files: copied.length, findings, committed: false };
  git(['init', '-q', '-b', 'main'], abs);
  git(['add', '-A'], abs);
  git(['-c', 'user.name=Gamers Generation', '-c', 'user.email=noreply@users.noreply.github.com', 'commit', '-q', '-m', 'GGXR Test Kit: initial public source'], abs);
  return { dest: abs, files: copied.length, findings, committed: true, head: git(['rev-parse', '--short', 'HEAD'], abs).trim() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'list') { console.log(listPublicFiles().join('\n')); }
  else if (cmd === 'scan') {
    const root = arg ? path.resolve(arg) : ROOT;
    const files = arg ? walk(root) : listPublicFiles();
    const f = scanFiles(root, files);
    console.log(`scanned ${files.length} files in ${root}: ${f.length} finding(s)`);
    if (f.length) { console.log(formatFindings(f)); process.exit(1); }
  } else if (cmd === 'export' && arg) {
    const r = exportTree(arg);
    console.log(`exported ${r.files} files to ${r.dest}; ${r.findings.length} finding(s)${r.committed ? `; committed ${r.head} on main (no remote)` : '; NOT committed'}`);
    if (r.findings.length) { console.log(formatFindings(r.findings)); process.exit(1); }
  } else { console.error('usage: node scripts/public-tree.mjs list | scan [dir] | export <dest>'); process.exit(2); }
}
