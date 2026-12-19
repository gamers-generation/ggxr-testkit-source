// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { FrameBuffer } from '../common';
import { dotCluster, renderReflections, ringThickness, shapeBounds, sizePx, type RState } from './geometry';
import manifest from './manifest.json';
import mod from './index';

const SIZES: [number, number][] = [[1920, 1080], [1920, 1200], [3840, 2160]];
const W = '#ffffff';
const K = '#000000';

function draw(w: number, h: number, st: Partial<RState>): FrameBuffer {
  const fb = new FrameBuffer(w, h);
  renderReflections(fb, w, h, { shape: 'box', size: 20, pos: 'centre', level: 255, ...st });
  expect(fb.imageSmoothingEnabled).toBe(false);
  return fb;
}

describe('reflections manifest', () => {
  it('is an optics test with documented codes and no flash need', () => {
    expect(manifest.id).toBe('reflections');
    expect(manifest.category).toBe('optics');
    expect(manifest.description).toContain('#000000');
    expect(manifest.description).toContain('#ffffff');
    expect(manifest).not.toHaveProperty('needs');
    expect(typeof mod.mount).toBe('function');
    expect(mod.gesture?.('swipe-left')).toBeTypeOf('boolean');
  });
});

describe('reflections geometry', () => {
  it('1920x1080 box centre is 216x216 at (852,432)', () => {
    expect(sizePx(1920, 1080, 20)).toBe(216);
    expect(shapeBounds({ shape: 'box', size: 20, pos: 'centre', level: 255 }, 1920, 1080)).toEqual([{ x: 852, y: 432, w: 216, h: 216 }]);
  });
  for (const [w, h] of SIZES) {
    const S = sizePx(w, h, 20);
    it(`box ${w}x${h}: exactly S*S white pixels, hard edges, black elsewhere`, () => {
      const fb = draw(w, h, {});
      const [b] = shapeBounds({ shape: 'box', size: 20, pos: 'centre', level: 255 }, w, h);
      expect(b.w).toBe(S);
      expect(fb.count(W)).toBe(S * S);
      expect(fb.px(b.x, b.y)).toBe(W);
      expect(fb.px(b.x + S - 1, b.y + S - 1)).toBe(W);
      expect(fb.px(b.x - 1, b.y)).toBe(K);
      expect(fb.px(b.x, b.y - 1)).toBe(K);
      expect(fb.px(b.x + S, b.y)).toBe(K);
      expect(fb.px(0, 0)).toBe(K);
      expect(fb.px(w - 1, h - 1)).toBe(K);
    });
    it(`box ${w}x${h}: edge and corner are flush`, () => {
      const e = draw(w, h, { pos: 'edge' });
      const [be] = shapeBounds({ shape: 'box', size: 20, pos: 'edge', level: 255 }, w, h);
      expect(be.x + be.w).toBe(w);
      expect(e.px(w - 1, be.y)).toBe(W);
      const c = draw(w, h, { pos: 'corner' });
      expect(c.px(w - 1, 0)).toBe(W);
      expect(c.px(w - S - 1, 0)).toBe(K);
      expect(c.count(W)).toBe(S * S);
    });
    it(`brightness code is exact grey ${w}x${h}`, () => {
      const fb = draw(w, h, { level: 128 });
      const [b] = shapeBounds({ shape: 'box', size: 20, pos: 'centre', level: 128 }, w, h);
      expect(fb.px(b.x + 1, b.y + 1)).toBe('#808080');
    });
    it(`ring ${w}x${h}: hollow centre, stroke thickness exact`, () => {
      const fb = draw(w, h, { shape: 'ring' });
      const [b] = shapeBounds({ shape: 'ring', size: 20, pos: 'centre', level: 255 }, w, h);
      const t = ringThickness(S);
      const cx = b.x + S / 2, cy = b.y + S / 2;
      expect(fb.px(cx, cy)).toBe(K);
      // top of the ring along the vertical centre line: rows b.y .. b.y+t-1 white
      expect(fb.px(cx, b.y)).toBe(W);
      expect(fb.px(cx, b.y + t - 1)).toBe(W);
      expect(fb.px(cx, b.y + t)).toBe(K);
      expect(fb.px(cx, b.y - 1)).toBe(K);
      expect(fb.px(b.x + 1, b.y + 1)).toBe(K); // bbox corner is outside the circle
      expect(fb.count(W)).toBeGreaterThan(0);
    });
    it(`dots ${w}x${h}: 9 dots, centres lit, gaps dark`, () => {
      const fb = draw(w, h, { shape: 'dots' });
      const [b] = shapeBounds({ shape: 'dots', size: 20, pos: 'centre', level: 255 }, w, h);
      const { d, dots } = dotCluster(b);
      expect(dots).toHaveLength(9);
      for (const p of dots) {
        expect(fb.px(p.x + Math.floor(d / 2), p.y + Math.floor(d / 2))).toBe(W);
        expect(fb.px(p.x - 1, p.y + Math.floor(d / 2))).toBe(K);
      }
      expect(fb.px(dots[0].x + d + 1, dots[0].y + Math.floor(d / 2))).toBe(K);
    });
    it(`godrays ${w}x${h}: full-width bars`, () => {
      const H = Math.max(2, Math.round(S / 5));
      const c = draw(w, h, { shape: 'godrays', pos: 'corner' });
      expect(c.count(W)).toBe(w * H);
      expect(c.px(0, 0)).toBe(W);
      expect(c.px(w - 1, H - 1)).toBe(W);
      expect(c.px(w - 1, H)).toBe(K);
      const e = draw(w, h, { shape: 'godrays', pos: 'edge' });
      expect(e.count(W)).toBe(2 * w * H);
      expect(e.px(5, h - 1)).toBe(W);
      expect(e.px(5, h - H - 1)).toBe(K);
      const m = draw(w, h, { shape: 'godrays', pos: 'centre' });
      expect(m.count(W)).toBe(w * H);
      expect(m.px(0, 0)).toBe(K);
    });
    it(`text ${w}x${h}: white text drawn centred on black`, () => {
      const fb = draw(w, h, { shape: 'text' });
      expect(fb.texts).toHaveLength(1);
      expect(fb.texts[0].text).toBe('REFLECTION');
      expect(fb.texts[0].style).toBe(W);
      expect(fb.texts[0].x).toBe(w / 2);
      expect(fb.count(W)).toBe(0); // glyphs are not rasterised in the software buffer
    });
  }
  it('custom position clamps on screen', () => {
    const [b] = shapeBounds({ shape: 'box', size: 20, pos: 'custom', level: 255, cx: -500, cy: 99999 }, 1920, 1080);
    expect(b).toEqual({ x: 0, y: 1080 - 216, w: 216, h: 216 });
  });
});
