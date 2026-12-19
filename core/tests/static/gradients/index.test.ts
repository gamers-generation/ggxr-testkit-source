// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { BAYER4, colorFor, ditherCode, render, steppedCode, type GradState } from './render';
import { pixelAt } from '../_shared/frame';
import { installFakeDom, SIZES } from '../_shared/testdom';
import manifest from './manifest.json';
import mod from './index';

const K = (key: string) => ({ key }) as KeyboardEvent;

describe('gradients', () => {
  it('stepped code geometry', () => {
    expect(steppedCode(0, 3840)).toBe(0);
    expect(steppedCode(14, 3840)).toBe(0);
    expect(steppedCode(15, 3840)).toBe(1);
    expect(steppedCode(3839, 3840)).toBe(255);
    // 1920: 7 px bands, 64 px margins
    expect(steppedCode(63, 1920)).toBe(0);
    expect(steppedCode(64 + 6, 1920)).toBe(0);
    expect(steppedCode(64 + 7, 1920)).toBe(1);
    expect(steppedCode(64 + 7 * 255, 1920)).toBe(255);
    expect(steppedCode(1919, 1920)).toBe(255);
    expect(manifest).not.toHaveProperty('needs');
  });
  it('bayer matrix is a permutation of 0..15', () => {
    expect([...BAYER4.flat()].sort((a, b) => a - b)).toEqual(Array.from({ length: 16 }, (_, i) => i));
  });
  it('dither averages to the 10-bit level', () => {
    // v & 3 == 2 over a 4x4 tile -> 8 of 16 pixels rounded up
    const L = 1024;
    const t = 2; // v = 2 -> base 0, frac 2
    let ups = 0;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) ups += ditherCode(t, L, x, y);
    expect(ups).toBe(8);
    expect(ditherCode(1023, 1024, 0, 0)).toBe(255);
    expect(ditherCode(0, 1024, 3, 3)).toBe(0);
  });
  for (const [w, h] of SIZES) {
    it(`${w}x${h} stepped horizontal bands`, () => {
      for (let ch = 0; ch < 4; ch++) {
        const s: GradState = { channel: ch, mode: 0, dir: 'h' };
        const d = render(w, h, s);
        expect(d.length).toBe(w * h * 4);
        const bw = Math.floor(w / 256);
        const m = Math.floor((w - 256 * bw) / 2);
        for (const code of [0, 1, 17, 128, 254, 255]) {
          const x0 = code === 0 ? 0 : m + code * bw;
          for (const x of [x0, m + code * bw + bw - 1]) {
            expect(pixelAt(d, w, x, 0)).toEqual(colorFor(ch, code));
            expect(pixelAt(d, w, x, h - 1)).toEqual(colorFor(ch, code));
          }
        }
        // band widths: every code between 1 and 254 spans exactly bw columns
        const counts = new Map<number, number>();
        for (let x = 0; x < w; x++) {
          const c = pixelAt(d, w, x, 3)[ch === 0 ? 0 : ch - 1];
          counts.set(c, (counts.get(c) ?? 0) + 1);
        }
        for (let c = 1; c < 255; c++) expect(counts.get(c)).toBe(bw);
        expect(counts.get(0)).toBe(m + bw);
        expect(counts.get(255)! >= bw).toBe(true);
        // other channels stay 0
        const px = pixelAt(d, w, w >> 1, 1);
        if (ch === 1) expect([px[1], px[2]]).toEqual([0, 0]);
        if (ch === 2) expect([px[0], px[2]]).toEqual([0, 0]);
        if (ch === 3) expect([px[0], px[1]]).toEqual([0, 0]);
      }
    });
    it(`${w}x${h} stepped vertical and dither`, () => {
      const v = render(w, h, { channel: 0, mode: 0, dir: 'v' });
      expect(pixelAt(v, w, 0, 0)).toEqual([0, 0, 0]);
      expect(pixelAt(v, w, w - 1, h - 1)).toEqual([255, 255, 255]);
      expect(pixelAt(v, w, 5, 0)).toEqual(pixelAt(v, w, w - 5, 0));
      const dd = render(w, h, { channel: 2, mode: 1, dir: 'h' });
      expect(pixelAt(dd, w, 0, 0)).toEqual([0, 0, 0]);
      for (const [x, y] of [[0, 0], [1, 1], [w >> 1, 7], [w - 1, h - 1], [w - 2, 5]]) {
        const t = x;
        expect(pixelAt(dd, w, x, y)).toEqual([0, ditherCode(t, w, x, y), 0]);
      }
      // mid-point is about 128
      const mid = pixelAt(dd, w, w >> 1, 0)[1];
      expect(Math.abs(mid - 128)).toBeLessThanOrEqual(1);
      // deterministic
      const again = render(w, h, { channel: 2, mode: 1, dir: 'h' });
      expect(Buffer.compare(Buffer.from(dd), Buffer.from(again))).toBe(0);
    });
  }
  it('keys and gestures step through ramps', () => {
    const env = installFakeDom(1920, 1080, 1, { channel: 'grey', mode: 'stepped', direction: 'h' });
    try {
      mod.mount(env.el, env.ctx);
      expect(env.huds.at(-1)).toContain('grey ramp  8-bit stepped');
      mod.gesture!('swipe-left');
      expect(env.huds.at(-1)).toContain('grey ramp  10-bit-look');
      mod.gesture!('tap');
      expect(env.huds.at(-1)).toContain('red ramp  8-bit');
      mod.gesture!('swipe-right');
      expect(env.huds.at(-1)).toContain('grey ramp  10-bit');
      mod.gesture!('swipe-right'); mod.gesture!('swipe-right');
      expect(env.huds.at(-1)).toContain('blue ramp  10-bit');
      mod.gesture!('swipe-up');
      expect(env.huds.at(-1)).toContain('vertical');
      mod.key!(K('d'));
      expect(env.huds.at(-1)).toContain('horizontal');
      mod.key!(K('t'));
      expect(env.huds.at(-1)).toContain('blue ramp  8-bit');
      mod.unmount();
    } finally { env.restore(); }
  });
});
