// SPDX-License-Identifier: GPL-3.0-only
// Copies the tracked Android media subset (media/apk) into the Android web bundle (mobile/www/media/public).
//   node scripts/android-media.mjs [--pack <dir>] [--out <dir>] [--max-file-mb 10] [--max-total-mb 60] [--allow-empty] [--allow-unhashed]
// Every file must exist and match its sha256 from the manifest (fails otherwise). Refresh media/apk from the local
// public pack with `node media/tools/export-apk-media.mjs`.
// Only public media is read; every copied file must have a LICENSES.json entry that is not private, or the script
// fails. Audio items keep their Opus variant only, PCM/WAV is never copied, and no single file may exceed --max-file-mb.
// The full public pack (~1 GB) stays a desktop download.
// Blocked media (a track whose licence is unknown, media/tools/blocked-media.mjs) is refused by item id, file name, title
// and sha256, and the copied APK media folder is scanned again after the copy.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BLOCKED, blockedName, isBlockedHash } from '../media/tools/blocked-media.mjs';
import { auditBlockedTree, UNKNOWN_LICENSES } from '../media/tools/license-audit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Pure selection. Returns { items, files, bytes, dropped } or throws on a licence problem.
 * `manifest`: the public pack manifest. `ledger`: its LICENSES.json.
 */
export function selectLite(manifest, ledger, { maxFileBytes = 10e6, maxTotalBytes = 60e6, blocked = BLOCKED } = {}) {
  if (!manifest || manifest.flavor !== 'public') throw new Error('android media: the pack manifest is not a public pack');
  const files = ledger?.files ?? {};
  const items = [];
  const dropped = [];
  let bytes = 0;
  for (const it of manifest.items ?? []) {
    if (!it.licenseId || UNKNOWN_LICENSES.includes(String(it.licenseId).toLowerCase())) throw new Error(`android media: ${it.id} has no public licence`);
    if (blockedName(it.id, blocked) || blockedName(it.title ?? '', blocked) || (it.variants ?? []).some((v) => blockedName(v.file, blocked))) throw new Error(`android media: ${it.id} is blocked media (licence unknown, local-media build only)`);
    let vs = (it.variants ?? []).filter((v) => v.codec !== 'pcm' && !/\.wav$/i.test(v.file) && v.bytes <= maxFileBytes);
    if (it.kind === 'audio') { const opus = vs.filter((v) => v.codec === 'opus'); if (opus.length) vs = opus.slice(0, 1); }
    if (!vs.length) { dropped.push(it.id); continue; }
    const size = vs.reduce((s, v) => s + v.bytes, 0);
    if (bytes + size > maxTotalBytes) { dropped.push(it.id); continue; }
    for (const v of vs) {
      const e = files[v.file];
      if (e?.license && UNKNOWN_LICENSES.includes(String(e.license).toLowerCase())) throw new Error(`android media: ${v.file} has an unknown licence (${e.license})`);
      if (!e || !e.license || e.license === 'private') throw new Error(`android media: ${v.file} has no licence entry in LICENSES.json`);
      if (/^CC-BY/i.test(e.license) && !e.attribution) throw new Error(`android media: ${v.file} (${e.license}) has no attribution`);
    }
    bytes += size;
    items.push({ ...it, variants: vs });
  }
  return { items, files: items.flatMap((i) => i.variants.map((v) => v.file)), bytes, dropped };
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/**
 * Checks that every selected file exists and matches its sha256 (manifest variant and ledger entry; at least one must
 * carry a hash unless allowUnhashed). Throws a clear error naming the file. Pure apart from reading the files.
 */
export function verifyFiles(pack, sel, ledger, { allowUnhashed = false, blocked = BLOCKED } = {}) {
  for (const it of sel.items) {
    for (const v of it.variants) {
      const f = v.file;
      const p = path.join(pack, f);
      if (!existsSync(p)) throw new Error(`android media: ${f} is missing from ${path.relative(root, pack) || pack} (run: node media/tools/export-apk-media.mjs)`);
      const want = [v.sha256, ledger?.files?.[f]?.sha256].filter(Boolean).map((h) => String(h).toLowerCase());
      if (!want.length) { if (allowUnhashed) continue; throw new Error(`android media: ${f} has no sha256 in the manifest or LICENSES.json`); }
      if (new Set(want).size > 1) throw new Error(`android media: ${f}: manifest and LICENSES.json disagree on the sha256`);
      const got = sha256File(p);
      if (isBlockedHash(got, blocked) || want.some((h) => isBlockedHash(h, blocked))) throw new Error(`android media: ${f} is blocked media (sha256 ${got}; licence unknown, local-media build only)`);
      if (got !== want[0]) throw new Error(`android media: ${f} has sha256 ${got}, the manifest says ${want[0]}`);
    }
  }
}

function main(argv) {
  const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
  const pack = path.resolve(root, opt('--pack', 'media/apk'));
  const allowUnhashed = argv.includes('--allow-unhashed');
  const out = path.resolve(root, opt('--out', 'mobile/www/media/public'));
  const maxFileBytes = Number(opt('--max-file-mb', '10')) * 1e6;
  const maxTotalBytes = Number(opt('--max-total-mb', '60')) * 1e6;
  mkdirSync(out, { recursive: true });
  const mf = path.join(pack, 'manifest.json');
  if (!existsSync(mf)) {
    if (argv.includes('--allow-empty')) {
      console.warn(`[android-media] no media at ${path.relative(root, pack)}: the APK gets no built-in media (own files still work)`);
      writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ version: 1, flavor: 'public', items: [] }, null, 2));
      return;
    }
    throw new Error(`android media: ${path.relative(root, pack) || pack}/manifest.json is missing (the tracked media/apk folder is incomplete; pass --allow-empty to build an APK without built-in media)`);
  }
  const manifest = JSON.parse(readFileSync(mf, 'utf8'));
  const ledger = JSON.parse(readFileSync(path.join(pack, 'LICENSES.json'), 'utf8'));
  const sel = selectLite(manifest, ledger, { maxFileBytes, maxTotalBytes });
  verifyFiles(pack, sel, ledger, { allowUnhashed });
  for (const f of sel.files) {
    const src = path.join(pack, f);
    const dst = path.join(out, f);
    if (!path.resolve(dst).startsWith(path.resolve(out) + path.sep)) throw new Error(`android media: bad path ${f}`);
    mkdirSync(path.dirname(dst), { recursive: true });
    copyFileSync(src, dst);
  }
  const keep = new Set(sel.files);
  const ledgerOut = { ...ledger, files: Object.fromEntries(Object.entries(ledger.files ?? {}).filter(([k]) => keep.has(k)).map(([k, v]) => [k, { license: v.license, attribution: v.attribution, source: v.source, itemId: v.itemId }])) };
  const items = sel.items.map((it) => ({ ...it, variants: it.variants.map(({ sha256: _h, ...v }) => v) })); // hashes stay in media/apk, the APK manifest is unchanged
  writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ ...manifest, items, note: 'Android subset of the public pack' }, null, 2));
  writeFileSync(path.join(out, 'LICENSES.json'), JSON.stringify(ledgerOut, null, 2));
  const blocked = auditBlockedTree(out);
  if (!blocked.ok) throw new Error(`android media: blocked media in ${path.relative(root, out)}:\n${blocked.errors.map((e) => `  FAIL ${e}`).join('\n')}`);
  console.log(`[android-media] ${sel.items.length} items, ${sel.files.length} files, ${(sel.bytes / 1e6).toFixed(1)} MB -> ${path.relative(root, out)}`);
  if (sel.dropped.length) console.log(`[android-media] left out (too big for the APK): ${sel.dropped.join(', ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(String(e?.message ?? e)); process.exit(1); }
}
