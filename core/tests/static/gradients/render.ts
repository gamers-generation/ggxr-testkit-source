// SPDX-License-Identifier: GPL-3.0-only
import { Frame } from '../_shared/frame';

export const CHANNELS = ['grey', 'red', 'green', 'blue'] as const;
export type Channel = (typeof CHANNELS)[number];
export type Mode = 'stepped' | 'dither';
export const MODES: readonly Mode[] = ['stepped', 'dither'];
export type Dir = 'h' | 'v';

export interface GradState { channel: number; mode: number; dir: Dir }

/** Combined step index: channel*2 + mode (stepped then dithered for each channel). */
export const stepCount = CHANNELS.length * MODES.length;
export const stepIndex = (s: GradState): number => s.channel * 2 + s.mode;
export function fromStepIndex(i: number, dir: Dir): GradState {
  const n = ((i % stepCount) + stepCount) % stepCount;
  return { channel: n >> 1, mode: n & 1, dir };
}

/**
 * 8-bit stepped ramp along an axis of length L: 256 bands (codes 0..255) of EQUAL width
 * bw = floor(L/256) device pixels, centred; margin m = floor((L - 256*bw)/2) pixels at each
 * side take code 0 (start) and 255 (end), extra odd pixel goes to the end.
 * 1920 -> bw 7 (1792 px, m 64); 1080 -> bw 4 (1024, m 28); 1200 -> bw 4 (1024, m 88);
 * 3840 -> bw 15 (exact, m 0); 2160 -> bw 8 (2048, m 56). Falls back to floor(t*256/L) if L < 256.
 */
export function steppedCode(t: number, L: number): number {
  const bw = Math.floor(L / 256);
  if (bw < 1) return Math.min(255, Math.floor((t * 256) / L));
  const m = Math.floor((L - 256 * bw) / 2);
  return Math.max(0, Math.min(255, Math.floor((t - m) / bw)));
}

export const BAYER4: readonly (readonly number[])[] = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/**
 * 10-bit-look ramp: 10-bit level v = floor(t*1024/L) (0..1023). 8-bit output = (v >> 2) + 1 when
 * (v & 3) * 4 > Bayer4[y & 3][x & 3] else (v >> 2); capped at 255. Deterministic ordered dither.
 */
export function ditherCode(t: number, L: number, x: number, y: number): number {
  const v = Math.floor((t * 1024) / L);
  const base = v >> 2;
  const frac = v & 3;
  return Math.min(255, base + (frac * 4 > BAYER4[y & 3][x & 3] ? 1 : 0));
}

export function colorFor(channel: number, code: number): [number, number, number] {
  return channel === 0 ? [code, code, code] : channel === 1 ? [code, 0, 0] : channel === 2 ? [0, code, 0] : [0, 0, code];
}

export function render(w: number, h: number, s: GradState): Uint8ClampedArray {
  const f = new Frame(w, h);
  const L = s.dir === 'h' ? w : h;
  if (s.mode === 0) {
    // stepped: colour is constant along the other axis, so fill one band-run at a time
    let t = 0;
    while (t < L) {
      const c = steppedCode(t, L);
      let t2 = t + 1;
      while (t2 < L && steppedCode(t2, L) === c) t2++;
      if (s.dir === 'h') f.rect(t, 0, t2 - t, h, colorFor(s.channel, c));
      else f.rect(0, t, w, t2 - t, colorFor(s.channel, c));
      t = t2;
    }
  } else {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = ditherCode(s.dir === 'h' ? x : y, L, x, y);
        f.px(x, y, colorFor(s.channel, c));
      }
    }
  }
  return f.data;
}
