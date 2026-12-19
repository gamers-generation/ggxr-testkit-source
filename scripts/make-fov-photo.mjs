// SPDX-License-Identifier: GPL-3.0-only
// Synthetic FOV method B photos for QA of the photo dialog (core/ui/fovdialog.ts): a photo of the fov-camera "board" view
// and one of the "measure" view, as seen by a virtual camera. Writes PNGs and prints the truth.
//   node scripts/make-fov-photo.mjs [--out qa-shots/p4/fov] [--focal 1300] [--k1 -0.1] 
import { build } from 'esbuild';
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const get = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };
const outDir = path.resolve(get('out', path.join(root, 'qa-shots', 'p4', 'fov')));
const F = Number(get('focal', '1300'));
const K1 = Number(get('k1', '-0.1'));
const W = 1440, H = 810, COLS = 9, ROWS = 6, SQ = 33;

const tmp = mkdtempSync(path.join(tmpdir(), 'ggxr-synth-'));
const bundle = path.join(tmp, 'synth.mjs');
await build({ entryPoints: [path.join(root, 'core', 'fov', 'synth.ts')], bundle: true, format: 'esm', platform: 'node', outfile: bundle, logLevel: 'error' });
const { renderBoardPhoto, renderMarkerPhoto } = await import(pathToFileURL(bundle).href);

function writePng(file, image) {
  const png = new PNG({ width: image.width, height: image.height });
  const g = image.data;
  const stride = g.length === image.width * image.height ? 1 : 4;
  for (let i = 0; i < image.width * image.height; i++) {
    const v = g[i * stride];
    png.data[i * 4] = v; png.data[i * 4 + 1] = v; png.data[i * 4 + 2] = v; png.data[i * 4 + 3] = 255;
  }
  writeFileSync(file, PNG.sync.write(png));
}

mkdirSync(outDir, { recursive: true });
const Z = (F * (COLS + 1) * SQ) / (0.78 * W);
const board = renderBoardPhoto({ screen: { w: 1920, h: 1080 }, cols: COLS, rows: ROWS, squareMm: SQ, distanceMm: Z, cam: { width: W, height: H, focalPx: F, k1: K1 }, opts: { seed: 3, blurSigma: 1, noiseSigma: 3 } });
writePng(path.join(outDir, 'board.png'), board.image);
const trueH = 2 * Math.atan((0.66 * W) / (2 * F)) * (180 / Math.PI);
const mk = renderMarkerPhoto({ screen: { w: 1920, h: 1080, hFovDeg: trueH }, cam: { width: W, height: H, focalPx: F, k1: K1 }, screenTilt: { yawDeg: 6 }, opts: { blurSigma: 1, seed: 2 } });
writePng(path.join(outDir, 'measure.png'), mk.image);
const info = { board: path.join(outDir, 'board.png'), measure: path.join(outDir, 'measure.png'), squareMm: SQ, distanceMm: Math.round(Z * 10) / 10, cols: COLS, rows: ROWS, camera: { width: W, height: H, focalPx: F, k1: K1 }, truth: { hDeg: mk.truth.hDeg, vDeg: mk.truth.vDeg } };
writeFileSync(path.join(outDir, 'truth.json'), JSON.stringify(info, null, 2));
console.log(JSON.stringify(info, null, 2));
