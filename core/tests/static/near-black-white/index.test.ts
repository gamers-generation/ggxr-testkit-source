// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  BLACK_CODES, WHITE_CODES, barSpan, plugeBars, plugeSpan, plugeY, render, stripHeight,
} from './render';
import { pixelAt } from '../_shared/frame';
import { installFakeDom, SIZES } from '../_shared/testdom';
import manifest from './manifest.json';
import mod from './index';

const K = (key: string) => ({ key }) as KeyboardEvent;
const g = (c: number) => [c, c, c];

describe('near-black-white', () => {
  it('codes are exact and documented', () => {
    expect(BLACK_CODES[0]).toBe(0);
    expect(BLACK_CODES.at(-1)).toBe(20);
    expect(BLACK_CODES.length).toBe(21);
    expect(WHITE_CODES[0]).toBe(230);
    expect(WHITE_CODES.at(-1)).toBe(255);
    expect(WHITE_CODES.length).toBe(26);
    expect(plugeBars(0)).toEqual([0, 2, 4]);
    expect(plugeBars(16)).toEqual([12, 14, 16, 18, 20]);
    expect(manifest.description).toContain('codes 0,1,2,...,20');
    expect(manifest.description).toContain('230,231,...,255');
    expect(manifest.description).toContain('codes 0, 2, 4');
    expect(manifest.description).toContain('12, 14, 16, 18, 20');
    expect(manifest).not.toHaveProperty('needs');
  });
  for (const [w, h] of SIZES) {
    it(`${w}x${h} bars`, () => {
      const barH = h - stripHeight(h);
      for (const [view, codes] of [[0, BLACK_CODES], [1, WHITE_CODES]] as const) {
        const d = render(w, h, { view });
        expect(d.length).toBe(w * h * 4);
        let prevEnd = 0;
        codes.forEach((c, i) => {
          const [x0, x1] = barSpan(i, codes.length, w);
          expect(x0).toBe(prevEnd);
          prevEnd = x1;
          expect(pixelAt(d, w, x0, 0)).toEqual(g(c));
          expect(pixelAt(d, w, x1 - 1, 0)).toEqual(g(c));
          expect(pixelAt(d, w, x0, barH - 1)).toEqual(g(c));
          expect(pixelAt(d, w, Math.floor((x0 + x1) / 2), Math.floor(barH / 2))).toEqual(g(c));
          expect(Math.abs(x1 - x0 - w / codes.length)).toBeLessThan(1);
        });
        expect(prevEnd).toBe(w);
        // strip background
        expect(pixelAt(d, w, 0, h - 1)).toEqual(g(view === 0 ? 0 : 255));
      }
      // label pixels exist in the strip
      const d0 = render(w, h, { view: 0 });
      let lab = 0;
      for (let y = barH; y < h; y++) for (let x = 0; x < w; x++) if (d0[(y * w + x) * 4] === 128) lab++;
      expect(lab).toBeGreaterThan(100);
    });
    it(`${w}x${h} pluge`, () => {
      const [y0, y1] = plugeY(h);
      for (const [view, base] of [[2, 0], [3, 16]] as const) {
        const d = render(w, h, { view });
        const bars = plugeBars(base);
        expect(pixelAt(d, w, 0, 0)).toEqual(g(base));
        expect(pixelAt(d, w, w - 1, h - 1)).toEqual(g(base));
        bars.forEach((c, i) => {
          const [x0, x1] = plugeSpan(i, bars.length, w);
          const my = Math.floor((y0 + y1) / 2);
          expect(pixelAt(d, w, x0, y0)).toEqual(g(c));
          expect(pixelAt(d, w, x1 - 1, y1 - 1)).toEqual(g(c));
          expect(pixelAt(d, w, Math.floor((x0 + x1) / 2), my)).toEqual(g(c));
          expect(pixelAt(d, w, x0 - 1, my)).toEqual(g(base));
          expect(pixelAt(d, w, x1, my)).toEqual(g(base));
          expect(pixelAt(d, w, x0, y0 - 1)).toEqual(g(base));
        });
      }
    });
  }
  it('keys and gestures toggle views', () => {
    const env = installFakeDom(1920, 1080, 1, { view: 'near-black' });
    try {
      mod.mount(env.el, env.ctx);
      expect(env.huds.at(-1)).toContain('codes 0-20');
      mod.gesture!('swipe-left');
      expect(env.huds.at(-1)).toContain('230-255');
      mod.gesture!('tap');
      expect(env.huds.at(-1)).toContain('PLUGE on 0');
      mod.gesture!('swipe-right');
      expect(env.huds.at(-1)).toContain('230-255');
      mod.key!(K('ArrowRight')); mod.key!(K(' '));
      expect(env.huds.at(-1)).toContain('PLUGE on 16');
      mod.key!(K('b'));
      expect(env.huds.at(-1)).toContain('codes 0-20');
      mod.key!(K('w'));
      expect(env.huds.at(-1)).toContain('230-255');
      mod.unmount();
    } finally { env.restore(); }
  });
});
