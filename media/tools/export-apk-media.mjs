#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Maintainer tool: refreshes media/apk/ (the tracked media the Android APK bundles) from the local public pack.
//   node media/tools/export-apk-media.mjs [--pack media/packs/public]
// Copies exactly the files scripts/android-media.mjs would select, verifies each sha256 against media/LICENSES.json,
// and writes media/apk/manifest.json (variants carry sha256) and media/apk/LICENSES.json (no local paths, SPDX ids).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectLite } from '../../scripts/android-media.mjs';
import { sha256 } from './license-audit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const pack = path.resolve(root, argv.includes('--pack') ? argv[argv.indexOf('--pack') + 1] : 'media/packs/public');
const out = path.join(root, 'media', 'apk');

/** SPDX identifier per ledger licence (see ASSETS-LICENSE.md). */
export const SPDX = { generated: 'CC0-1.0', CC0: 'CC0-1.0', 'CC-BY-4.0': 'CC-BY-4.0', 'owned-by-Kenzo': 'LicenseRef-GGXR-Music' };

const manifest = JSON.parse(readFileSync(path.join(pack, 'manifest.json'), 'utf8'));
const packLedger = JSON.parse(readFileSync(path.join(pack, 'LICENSES.json'), 'utf8'));
const tracked = JSON.parse(readFileSync(path.join(root, 'media', 'LICENSES.json'), 'utf8')); // already free of local paths
const sel = selectLite(manifest, packLedger);
const files = {};
for (const f of sel.files) {
  const src = path.join(pack, f);
  if (!existsSync(src)) throw new Error(`missing ${f} in ${pack}`);
  const e = tracked.files?.[f];
  if (!e?.sha256) throw new Error(`${f}: no sha256 in media/LICENSES.json`);
  const h = sha256(src);
  if (h !== e.sha256) throw new Error(`${f}: pack file hash ${h} differs from media/LICENSES.json ${e.sha256}`);
  const dst = path.join(out, f);
  mkdirSync(path.dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  if (sha256(dst) !== h) throw new Error(`${f}: copy differs`);
  const spdx = SPDX[e.license];
  if (!spdx) throw new Error(`${f}: no SPDX mapping for ${e.license}`);
  files[f] = { source: e.source, license: e.license, spdx, attribution: e.attribution, sha256: h, itemId: e.itemId, ...(e.sourceId ? { sourceId: e.sourceId } : {}) };
}
const items = sel.items.map((it) => ({ ...it, variants: it.variants.map((v) => ({ ...v, sha256: files[v.file].sha256 })) }));
writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify({ ...manifest, items, note: 'Android subset of the public pack' }, null, 2)}\n`);
writeFileSync(path.join(out, 'LICENSES.json'), `${JSON.stringify({ version: packLedger.version ?? 1, files }, null, 2)}\n`);
console.log(`[export-apk-media] ${items.length} items, ${sel.files.length} files, ${(sel.bytes / 1e6).toFixed(1)} MB -> media/apk`);
