// SPDX-License-Identifier: GPL-3.0-only
// One-off helper: turn "<code>|<instance>|<len>|<hex>" lines (stdin) into sanitised fixtures
// app/fixtures/edid/<code>.bin (serial zeroed, 0xFF descriptors blanked, checksums recomputed).
// Usage: node scripts/export-edid-fixtures.mjs CODE1 CODE2 ... < dump.txt
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const want = new Set(process.argv.slice(2));
const seen = new Set();
mkdirSync(path.join(root, 'app/fixtures/edid'), { recursive: true });
for (const line of readFileSync(0, 'utf8').split(/\r?\n/)) {
  const [code, , , hex] = line.split('|');
  if (!hex || !want.has(code) || seen.has(code)) continue;
  seen.add(code);
  const b = Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16)));
  b.fill(0, 12, 16);
  for (let blk = 0; blk * 128 < b.length; blk++) {
    const o = blk * 128;
    if (blk === 0) {
      for (let d = 54; d <= 108; d += 18) {
        if (b[o + d] === 0 && b[o + d + 1] === 0 && b[o + d + 3] === 0xff) {
          b.fill(0x20, o + d + 5, o + d + 18);
          b[o + d + 5] = 0x0a;
        }
      }
    }
    let sum = 0;
    for (let i = 0; i < 127; i++) sum += b[o + i];
    b[o + 127] = (256 - (sum & 255)) & 255;
  }
  writeFileSync(path.join(root, 'app/fixtures/edid', `${code}.bin`), b);
  console.log(code, b.length);
}
