// SPDX-License-Identifier: GPL-3.0-only
// Build flavour, shared by electron-builder.config.cjs, vite.config.ts and scripts/{build,dist,zip}.mjs.
// The public flavour is fully described here. The second flavour, "local" (the local-media build), takes its
// values from the local overlay folder (private/flavor.json), which the public tree does not have: there, the
// default is "public" and asking for "local" fails with a plain message. "private" is still accepted as an alias of "local".
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OVERLAY_FILE = path.join(ROOT, 'private', 'flavor.json');

const PUBLIC = Object.freeze({ flavor: 'public', appId: 'tv.gg.ggxr-testkit', productName: 'GGXR Test Kit', packs: ['public'], updates: true });

function hasLocalOverlay(file = OVERLAY_FILE) { return fs.existsSync(file); }

/** 'private' (the old name) means 'local'. Anything else is returned unchanged for the caller to validate. */
function normalizeFlavorName(v) { return v === 'private' ? 'local' : v; }

/** `requested` is --flavor or GGXR_FLAVOR; empty means the default (local when the overlay is present, else public). */
function resolveFlavor(requested, file = OVERLAY_FILE) {
  const want = normalizeFlavorName(requested) || (hasLocalOverlay(file) ? 'local' : 'public');
  if (want === 'public') return PUBLIC;
  if (want !== 'local') throw new Error(`invalid flavour "${want}" (expected local or public)`);
  if (!hasLocalOverlay(file)) throw new Error('The local-media build needs the local overlay folder (private/flavor.json), which this copy does not have. Build with --flavor public');
  const o = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const k of ['appId', 'productName']) if (typeof o[k] !== 'string' || !o[k]) throw new Error(`overlay flavor.json: "${k}" is missing`);
  const packs = Array.isArray(o.packs) && o.packs.length ? o.packs.map((p) => normalizeFlavorName(String(p))) : ['local', 'public'];
  return Object.freeze({ flavor: 'local', appId: o.appId, productName: o.productName, packs, updates: false });
}

module.exports = { resolveFlavor, hasLocalOverlay, normalizeFlavorName, PUBLIC, OVERLAY_FILE };
