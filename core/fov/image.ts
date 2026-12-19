// SPDX-License-Identifier: GPL-3.0-only
import type { PhotoImage } from './types';

/** Luminance as Float32 (0..255). Accepts RGBA or grayscale input. */
export function toGray(img: PhotoImage): Float32Array {
  const n = img.width * img.height;
  const out = new Float32Array(n);
  const d = img.data;
  if (d.length === n * 4) {
    for (let i = 0, j = 0; i < n; i++, j += 4) out[i] = 0.2126 * d[j] + 0.7152 * d[j + 1] + 0.0722 * d[j + 2];
  } else if (d.length === n) {
    for (let i = 0; i < n; i++) out[i] = d[i];
  } else {
    throw new Error(`image data length ${d.length} matches neither ${n} (gray) nor ${n * 4} (RGBA)`);
  }
  return out;
}

export function gaussKernel(sigma: number): Float32Array {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k[i + r] = v; s += v; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return k;
}

/** Separable gaussian blur with edge clamping. */
export function gaussBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0) return src.slice();
  const k = gaussKernel(sigma);
  const r = (k.length - 1) >> 1;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i;
        s += src[row + xx] * k[i + r];
      }
      tmp[row + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i;
        s += tmp[yy * w + x] * k[i + r];
      }
      out[y * w + x] = s;
    }
  }
  return out;
}

/** Bilinear sample at continuous coordinates (pixel centres at i + .5). */
export function sampleBilinear(a: Float32Array, w: number, h: number, x: number, y: number): number {
  let fx = x - 0.5, fy = y - 0.5;
  if (fx < 0) fx = 0; else if (fx > w - 1) fx = w - 1;
  if (fy < 0) fy = 0; else if (fy > h - 1) fy = h - 1;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = x0 + 1 < w ? x0 + 1 : x0, y1 = y0 + 1 < h ? y0 + 1 : y0;
  const tx = fx - x0, ty = fy - y0;
  const i00 = a[y0 * w + x0], i10 = a[y0 * w + x1], i01 = a[y1 * w + x0], i11 = a[y1 * w + x1];
  return (i00 * (1 - tx) + i10 * tx) * (1 - ty) + (i01 * (1 - tx) + i11 * tx) * ty;
}

/** Value at a quantile (0..1) of the data, via a 1024-bin histogram over [min, max]. */
export function quantile(a: Float32Array, q: number): number {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < a.length; i++) { const v = a[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!(hi > lo)) return lo;
  const bins = 1024;
  const hist = new Uint32Array(bins);
  const sc = (bins - 1) / (hi - lo);
  for (let i = 0; i < a.length; i++) hist[((a[i] - lo) * sc) | 0]++;
  const target = q * a.length;
  let acc = 0;
  for (let b = 0; b < bins; b++) { acc += hist[b]; if (acc >= target) return lo + (b + 0.5) / sc; }
  return hi;
}

/** Box downscale by an integer factor. */
export function downscale(a: Float32Array, w: number, h: number, f: number): { data: Float32Array; w: number; h: number } {
  if (f <= 1) return { data: a, w, h };
  const nw = Math.floor(w / f), nh = Math.floor(h / f);
  const out = new Float32Array(nw * nh);
  const inv = 1 / (f * f);
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      let s = 0;
      for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) s += a[(y * f + j) * w + x * f + i];
      out[y * nw + x] = s * inv;
    }
  }
  return { data: out, w: nw, h: nh };
}
