// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { LEVELS, levelCode, render, zoneLines } from './render';
import { pixelAt } from '../_shared/frame';
import { installFakeDom, SIZES } from '../_shared/testdom';
import manifest from './manifest.json';
import mod from './index';

const K = (key: string) => ({ key }) as KeyboardEvent;

describe('uniformity', () => {
  it('level codes are exact and documented', () => {
    expect(LEVELS.map(levelCode)).toEqual([13, 26, 51, 128, 191, 255]);
    for (const c of [13, 26, 51, 128, 191, 255]) expect(manifest.description).toContain(`(${c},${c},${c})`);
    expect(manifest.category).toBe('pixel');
    expect(manifest).not.toHaveProperty('needs');
  });
  for (const [w, h] of SIZES) {
    it(`${w}x${h} full field and zones`, () => {
      LEVELS.forEach((_, i) => {
        const d = render(w, h, { level: i, zones: false });
        expect(d.length).toBe(w * h * 4);
        const c = levelCode(LEVELS[i]);
        for (const [x, y] of [[0, 0], [w - 1, h - 1], [w >> 1, h >> 1], [w - 1, 0], [0, h - 1]]) {
          expect(pixelAt(d, w, x, y)).toEqual([c, c, c]);
        }
      });
      const { xs, ys } = zoneLines(w, h);
      expect(xs).toEqual([Math.floor(w / 3), Math.floor((2 * w) / 3)]);
      expect(ys).toEqual([Math.floor(h / 3), Math.floor((2 * h) / 3)]);
      const d = render(w, h, { level: 3, zones: true }); // 128 -> overlay 0
      expect(pixelAt(d, w, xs[0], 5)).toEqual([0, 0, 0]);
      expect(pixelAt(d, w, xs[0] - 1, 5)).toEqual([128, 128, 128]);
      expect(pixelAt(d, w, xs[0] + 1, 5)).toEqual([128, 128, 128]);
      expect(pixelAt(d, w, 5, ys[1])).toEqual([0, 0, 0]);
      expect(pixelAt(d, w, 5, ys[1] + 1)).toEqual([128, 128, 128]);
      const dark = render(w, h, { level: 0, zones: true });
      expect(pixelAt(dark, w, xs[1], 5)).toEqual([255, 255, 255]);
      let lab = 0;
      for (let y = 0; y < ys[0]; y++) for (let x = 0; x < xs[0]; x++) if (pixelAt(d, w, x, y)[0] === 0) lab++;
      expect(lab).toBeGreaterThan(50);
    });
  }
  it('keys and gestures step levels', () => {
    const env = installFakeDom(1920, 1080, 1, { level: '50', zones: false });
    try {
      mod.mount(env.el, env.ctx);
      expect(env.huds.at(-1)).toContain('50%  code 128');
      mod.gesture!('swipe-left');
      expect(env.huds.at(-1)).toContain('75%  code 191');
      mod.gesture!('swipe-right'); mod.gesture!('swipe-right');
      expect(env.huds.at(-1)).toContain('20%  code 51');
      mod.gesture!('tap');
      expect(env.huds.at(-1)).toContain('50%');
      mod.key!(K('ArrowLeft')); mod.key!(K('ArrowLeft')); mod.key!(K('ArrowLeft'));
      expect(env.huds.at(-1)).toContain('5%  code 13');
      mod.key!(K('ArrowLeft'));
      expect(env.huds.at(-1)).toContain('100%  code 255');
      mod.key!(K('z'));
      expect(env.huds.at(-1)).toContain('zones on');
      expect(env.canvases[0].puts.at(-1)!.w).toBe(1920);
      mod.unmount();
    } finally { env.restore(); }
  });
});
