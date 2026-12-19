// SPDX-License-Identifier: GPL-3.0-only
// Backgrounds for the pursuit test. Deterministic (no Math.random) so shots and cameras compare run to run.
import { clamp } from './math';

export type BgKind = 'black' | 'grey' | 'checker' | 'photo' | 'text';
export const BG_KINDS: BgKind[] = ['black', 'grey', 'checker', 'photo', 'text'];
export const BG_LABELS: Record<BgKind, string> = {
  black: 'black (0,0,0)', grey: 'mid-grey (128,128,128)', checker: 'checkerboard (0/255)',
  photo: 'detailed texture', text: 'text page',
};

export function parseBg(v: unknown): BgKind {
  return BG_KINDS.includes(v as BgKind) ? (v as BgKind) : 'checker';
}

/** Integer hash to [0,1). */
export function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

export function valueNoise(x: number, y: number, cell: number, seed: number): number {
  const gx = x / cell, gy = y / cell;
  const ix = Math.floor(gx), iy = Math.floor(gy);
  const fx = smooth(gx - ix), fy = smooth(gy - iy);
  const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** Photo-like grey value (0..255) at a device pixel: 3 octaves of value noise, fine grain and a contrast curve. */
export function photoValue(x: number, y: number): number {
  const n = 0.5 * valueNoise(x, y, 96, 1) + 0.28 * valueNoise(x, y, 32, 2) + 0.14 * valueNoise(x, y, 9, 3) + 0.08 * hash2(x, y, 4);
  return Math.round(smooth(clamp((n - 0.2) / 0.6, 0, 1)) * 255);
}

export function checkerCell(dpr: number): number {
  return 24 * Math.max(1, Math.round(dpr));
}

const TEXT_LINE = "GAMERS' GENERATION motion clarity test 0123456789 the quick brown fox jumps over the lazy dog ";

/** Paint a w x h background. Exact codes: black 0, grey 128, checker 0/255. */
export function paintBackground(g: CanvasRenderingContext2D, kind: BgKind, w: number, h: number, dpr: number): void {
  g.imageSmoothingEnabled = false;
  if (kind === 'black' || kind === 'grey') {
    g.fillStyle = kind === 'black' ? '#000000' : '#808080';
    g.fillRect(0, 0, w, h);
  } else if (kind === 'checker') {
    const c = checkerCell(dpr);
    g.fillStyle = '#000000';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#ffffff';
    for (let y = 0, j = 0; y < h; y += c, j++) {
      for (let x = (j & 1) * c; x < w; x += 2 * c) g.fillRect(x, y, Math.min(c, w - x), Math.min(c, h - y));
    }
  } else if (kind === 'photo') {
    const img = g.createImageData(w, h);
    const d = img.data;
    let o = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = photoValue(x, y);
        d[o] = v; d[o + 1] = v; d[o + 2] = v; d[o + 3] = 255;
        o += 4;
      }
    }
    g.putImageData(img, 0, 0);
  } else {
    g.fillStyle = '#e6e6e6';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#000000';
    g.textBaseline = 'top';
    const sizes = [Math.round(h / 54), Math.round(h / 36), Math.round(h / 24), Math.round(h / 80)];
    let y = 4, row = 0;
    while (y < h) {
      const fs = Math.max(8, sizes[row % sizes.length]);
      g.font = `${fs}px sans-serif`;
      const off = (row * 37) % 200;
      g.fillText(TEXT_LINE.repeat(Math.ceil(w / (fs * 6)) + 2).slice(off), 0, y);
      y += Math.round(fs * 1.3);
      row++;
    }
  }
}
