// SPDX-License-Identifier: GPL-3.0-only
// Launcher icons and splash screens for the APK, made from the real GG badge PNG (core/assets/gg_badge.png). The logo is
// only scaled and placed, never redrawn. Run after the logo changes:   node mobile/tools/make-icons.mjs
// Writes into mobile/android/app/src/main/res:
//   mipmap-<density>/ic_launcher.png, ic_launcher_round.png   48 dp legacy icons (badge on transparent)
//   mipmap-<density>/ic_launcher_foreground.png               108 dp adaptive foreground (badge inside the 66 dp safe zone);
//                                                             the background layer is the colour ic_launcher_background (black)
//   drawable-<density>/splash_icon.png                         288 dp Android 12+ splash icon (badge inside the 192 dp circle)
//   drawable*/splash.png                                       pre-12 splash: badge centred on black, same sizes as before
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PNG } = require('pngjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const res = path.join(root, 'mobile', 'android', 'app', 'src', 'main', 'res');
const src = PNG.sync.read(readFileSync(path.join(root, 'core', 'assets', 'gg_badge.png')));

const DENS = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

/** Premultiplied RGBA float copy of the source. */
const pm = new Float64Array(src.width * src.height * 4);
for (let i = 0; i < src.width * src.height; i++) {
  const a = src.data[i * 4 + 3] / 255;
  pm[i * 4] = src.data[i * 4] * a; pm[i * 4 + 1] = src.data[i * 4 + 1] * a; pm[i * 4 + 2] = src.data[i * 4 + 2] * a; pm[i * 4 + 3] = a;
}
const at = (x, y, c) => pm[(Math.min(src.height - 1, Math.max(0, y)) * src.width + Math.min(src.width - 1, Math.max(0, x))) * 4 + c];

/** The badge scaled to size x size (area average when shrinking, bilinear when growing), premultiplied. */
function badge(size) {
  const out = new Float64Array(size * size * 4);
  const s = src.width / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0, 0];
      if (s >= 1) {
        const x0 = x * s, x1 = x0 + s, y0 = y * s, y1 = y0 + s;
        let wsum = 0;
        for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++) {
          const wy = Math.min(y1, sy + 1) - Math.max(y0, sy);
          for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
            const w = wy * (Math.min(x1, sx + 1) - Math.max(x0, sx));
            for (let c = 0; c < 4; c++) acc[c] += at(sx, sy, c) * w;
            wsum += w;
          }
        }
        for (let c = 0; c < 4; c++) acc[c] /= wsum;
      } else {
        const fx = (x + 0.5) * s - 0.5, fy = (y + 0.5) * s - 0.5;
        const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
        for (let c = 0; c < 4; c++) {
          acc[c] = (at(ix, iy, c) * (1 - tx) + at(ix + 1, iy, c) * tx) * (1 - ty) + (at(ix, iy + 1, c) * (1 - tx) + at(ix + 1, iy + 1, c) * tx) * ty;
        }
      }
      out.set(acc, (y * size + x) * 4);
    }
  }
  return out;
}

/** Canvas w x h with a background (null = transparent) and the badge of diameter d centred. */
function compose(w, h, d, bg) {
  const png = new PNG({ width: w, height: h });
  const b = badge(d);
  const ox = Math.round((w - d) / 2), oy = Math.round((h - d) / 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bx = x - ox, by = y - oy;
      let r = 0, g = 0, bl = 0, a = 0;
      if (bx >= 0 && by >= 0 && bx < d && by < d) {
        const i = (by * d + bx) * 4;
        r = b[i]; g = b[i + 1]; bl = b[i + 2]; a = b[i + 3];
      }
      if (bg) { r += bg[0] * (1 - a); g += bg[1] * (1 - a); bl += bg[2] * (1 - a); a = 1; }
      const o = (y * w + x) * 4;
      png.data[o] = a > 0 ? Math.round(Math.min(255, r / a)) : 0;
      png.data[o + 1] = a > 0 ? Math.round(Math.min(255, g / a)) : 0;
      png.data[o + 2] = a > 0 ? Math.round(Math.min(255, bl / a)) : 0;
      png.data[o + 3] = Math.round(a * 255);
    }
  }
  return PNG.sync.write(png, { colorType: bg ? 2 : 6 });
}

const write = (rel, buf) => { writeFileSync(path.join(res, rel), buf); console.log(`  ${rel} (${buf.length} bytes)`); };
const BLACK = [0, 0, 0];

for (const [name, k] of Object.entries(DENS)) {
  const legacy = Math.round(48 * k);
  write(`mipmap-${name}/ic_launcher.png`, compose(legacy, legacy, Math.round(46 * k), null));
  write(`mipmap-${name}/ic_launcher_round.png`, compose(legacy, legacy, Math.round(46 * k), null));
  const fg = Math.round(108 * k);
  write(`mipmap-${name}/ic_launcher_foreground.png`, compose(fg, fg, Math.round(70 * k), null));
  const sp = Math.round(288 * k);
  write(`drawable-${name}/splash_icon.png`, compose(sp, sp, Math.round(184 * k), null));
}

// Pre-12 splash (window background of the launch theme): keep each existing file's size.
const splashDirs = ['drawable', ...['land', 'port'].flatMap((o) => Object.keys(DENS).map((d) => `drawable-${o}-${d}`))];
for (const dir of splashDirs) {
  const f = path.join(res, dir, 'splash.png');
  if (!existsSync(f)) continue;
  const { width, height } = PNG.sync.read(readFileSync(f));
  write(`${dir}/splash.png`, compose(width, height, Math.round(Math.min(width, height) * 0.42), BLACK));
}
