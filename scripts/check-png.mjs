// SPDX-License-Identifier: GPL-3.0-only
// Verify every pixel of a PNG equals an expected colour.
// node scripts/check-png.mjs <file> --expect '#ff0000' [--size 1920x1080]
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';

const args = process.argv.slice(2);
const file = args[0];
const get = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const expect = get('expect');
const expSize = get('size');
if (!file || !expect || !/^#[0-9a-fA-F]{6}$/.test(expect)) {
  console.error("usage: check-png.mjs <file> --expect '#rrggbb' [--size WxH]");
  process.exit(2);
}
const want = [1, 3, 5].map((i) => parseInt(expect.slice(i, i + 2), 16));
const png = PNG.sync.read(readFileSync(file));
const { width, height, data } = png;

let mismatch = 0;
let first = null;
let alphaBad = 0;
for (let i = 0, p = 0; i < data.length; i += 4, p++) {
  if (data[i] !== want[0] || data[i + 1] !== want[1] || data[i + 2] !== want[2]) {
    mismatch++;
    if (!first) first = { x: p % width, y: Math.floor(p / width), rgb: [data[i], data[i + 1], data[i + 2]] };
  }
  if (data[i + 3] !== 255) alphaBad++;
}
console.log(`${file}: ${width}x${height}, expected ${expect}, mismatched pixels: ${mismatch}${alphaBad ? `, non-opaque: ${alphaBad}` : ''}`);
if (first) console.log(`first mismatch at (${first.x},${first.y}) = rgb(${first.rgb.join(',')})`);
let ok = mismatch === 0 && alphaBad === 0;
if (expSize && `${width}x${height}` !== expSize) {
  console.log(`size mismatch: wanted ${expSize}`);
  ok = false;
}
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
