// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { SIZES_PCT, render, windowRect } from './render';
import { pixelAt } from '../_shared/frame';
import { installFakeDom, SIZES } from '../_shared/testdom';
import manifest from './manifest.json';
import mod from './index';

const K = (key: string) => ({ key }) as KeyboardEvent;
const W3: [number, number, number] = [255, 255, 255];

function whiteCount(d: Uint8ClampedArray): number {
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] === 255) n++;
  return n;
}

describe('apl-windows', () => {
  it('manifest documents sizes and codes', () => {
    expect(manifest.params[0].options!.map((o) => o.value)).toEqual(SIZES_PCT.map(String));
    expect(manifest.description).toContain('(64,64,64)');
    expect(manifest).not.toHaveProperty('needs');
  });
  for (const [W, H] of SIZES) {
    it(`${W}x${H} window geometry and pixels`, () => {
      SIZES_PCT.forEach((pct, i) => {
        const r = windowRect(W, H, pct);
        const target = (pct / 100) * W * H;
        expect(Math.abs(r.w * r.h - target)).toBeLessThanOrEqual(r.w / 2 + 1e-9);
        expect(Math.abs(r.w * r.h - target)).toBeLessThanOrEqual(Math.max(r.w, r.h));
        expect(r.x).toBe(Math.floor((W - r.w) / 2));
        expect(r.y).toBe(Math.floor((H - r.h) / 2));
        expect(Math.abs(r.w / r.h - W / H) / (W / H)).toBeLessThan(0.1);
        const d = render(W, H, { size: i, grey: false, label: false });
        expect(whiteCount(d)).toBe(r.w * r.h);
        expect(pixelAt(d, W, r.x, r.y)).toEqual(W3);
        expect(pixelAt(d, W, r.x + r.w - 1, r.y + r.h - 1)).toEqual(W3);
        if (pct < 100) {
          expect(pixelAt(d, W, r.x - 1, r.y)).toEqual([0, 0, 0]);
          expect(pixelAt(d, W, r.x + r.w, r.y)).toEqual([0, 0, 0]);
          expect(pixelAt(d, W, r.x, r.y - 1)).toEqual([0, 0, 0]);
          expect(pixelAt(d, W, r.x, r.y + r.h)).toEqual([0, 0, 0]);
          expect(pixelAt(d, W, 0, 0)).toEqual([0, 0, 0]);
          const g = render(W, H, { size: i, grey: true, label: false });
          expect(pixelAt(g, W, 0, 0)).toEqual([64, 64, 64]);
          expect(pixelAt(g, W, W - 1, H - 1)).toEqual([64, 64, 64]);
          expect(pixelAt(g, W, W >> 1, H >> 1)).toEqual(W3);
        }
      });
      expect(windowRect(W, H, 100)).toEqual({ x: 0, y: 0, w: W, h: H });
      expect(windowRect(W, H, 25)).toEqual(W === 1920 && H === 1080
        ? { x: 480, y: 270, w: 960, h: 540 } : windowRect(W, H, 25));
    });
  }
  it('1920x1080 known sizes', () => {
    expect(windowRect(1920, 1080, 25)).toEqual({ x: 480, y: 270, w: 960, h: 540 });
    expect(windowRect(3840, 2160, 25)).toEqual({ x: 960, y: 540, w: 1920, h: 1080 });
  });
  it('label draws only on request', () => {
    const a = render(1920, 1080, { size: 3, grey: false, label: false });
    const b = render(1920, 1080, { size: 3, grey: false, label: true });
    let diff = 0;
    for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i]) diff++;
    expect(diff).toBeGreaterThan(30);
  });
  it('keys and gestures step', () => {
    const env = installFakeDom(1920, 1080, 1, { size: '10', surround: 'black', label: false });
    try {
      mod.mount(env.el, env.ctx);
      expect(env.huds.at(-1)).toContain('10% area');
      mod.gesture!('swipe-left');
      expect(env.huds.at(-1)).toContain('25%');
      mod.gesture!('swipe-right'); mod.gesture!('swipe-right');
      expect(env.huds.at(-1)).toContain('5%');
      mod.gesture!('tap');
      expect(env.huds.at(-1)).toContain('10%');
      mod.key!(K('ArrowLeft')); mod.key!(K('ArrowLeft')); mod.key!(K('ArrowLeft')); mod.key!(K('ArrowLeft'));
      expect(env.huds.at(-1)).toContain('100%');
      mod.key!(K('g'));
      expect(env.huds.at(-1)).toContain('grey 64');
      mod.unmount();
    } finally { env.restore(); }
  });
});
