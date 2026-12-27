// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { layoutGeometry, geometryInfo, overscanInset, EDGE, OVERSCAN, MINOR, MAJOR, AXIS, CIRCLE, SQUARE, BG } from './layout';
import { makeBuf, rasterRects, px, SIZES } from '../_shared/testbuf';
import manifest from './manifest.json';

describe('geometry pixel values', () => {
  for (const [w, h] of SIZES) {
    describe(`${w}x${h}`, () => {
      const b = rasterRects(makeBuf(w, h, '#123456'), layoutGeometry(w, h, 60).ops);
      const gi = geometryInfo(w, h, 60);

      it('edge markers are the exact edge pixels, 1 px wide', () => {
        expect(px(b, 500, 0)).toBe(EDGE.top);
        expect(px(b, 500, h - 1)).toBe(EDGE.bottom);
        expect(px(b, 0, 500)).toBe(EDGE.left);
        expect(px(b, w - 1, 500)).toBe(EDGE.right);
        expect(px(b, 0, 0)).toBe(EDGE.top);
        expect(px(b, w - 1, h - 1)).toBe(EDGE.bottom);
        expect(px(b, 500, 1)).not.toBe(EDGE.top);
        expect(px(b, 500, h - 2)).not.toBe(EDGE.bottom);
        expect(px(b, 1, 500)).not.toBe(EDGE.left);
        expect(px(b, w - 2, 500)).not.toBe(EDGE.right);
      });

      it('grid centre axes are 1 px white, lines every cell, majors every 5th', () => {
        const { cx, cy } = gi;
        const y = cy - 17; // between horizontals
        expect(px(b, cx, y)).toBe(AXIS);
        expect(px(b, cx - 1, y)).toBe(BG);
        expect(px(b, cx + 1, y)).toBe(BG);
        expect(px(b, cx + 60, y)).toBe(MINOR);
        expect(px(b, cx + 300, y)).toBe(MAJOR);
        expect(px(b, cx - 300, y)).toBe(MAJOR);
        expect(px(b, cx + 61, y)).toBe(BG);
        expect(px(b, cx - 20, cy)).toBe(AXIS);
        expect(px(b, cx - 20, cy + 60)).toBe(MINOR);
      });

      it('circles are round: extremes touch the inscribed square, ring is 4-fold symmetric', () => {
        const { cx, cy, bigR } = gi;
        for (const [x, y] of [[cx + bigR, cy], [cx - bigR, cy], [cx, cy + bigR], [cx, cy - bigR]]) expect(px(b, x, y)).toBe(SQUARE);
        const count = (x0: number, y0: number, x1: number, y1: number) => {
          let n = 0;
          for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (px(b, x, y) === CIRCLE) n++;
          return n;
        };
        const r = bigR - 2;
        const q = [count(cx + 1, cy + 1, cx + r, cy + r), count(cx - r, cy + 1, cx - 1, cy + r), count(cx + 1, cy - r, cx + r, cy - 1), count(cx - r, cy - r, cx - 1, cy - 1)];
        expect(q[0]).toBeGreaterThan(bigR);
        expect(new Set(q).size).toBe(1);
      });

      it('inscribed square is 2r+1 square with 1 px sides', () => {
        const { cx, cy, bigR } = gi;
        expect(px(b, cx - bigR, cy - bigR + 20)).toBe(SQUARE);
        expect(px(b, cx + bigR, cy - bigR + 20)).toBe(SQUARE);
        expect(px(b, cx - bigR + 20, cy - bigR)).toBe(SQUARE);
        expect(px(b, cx - bigR + 20, cy + bigR)).toBe(SQUARE);
      });

      it('overscan markers sit at pct/200 of each dimension', () => {
        for (const o of OVERSCAN.filter((q) => q.pct > 0)) {
          const ix = overscanInset(w, o.pct), iy = overscanInset(h, o.pct);
          expect(px(b, ix, iy + 40)).toBe(o.color);
          expect(px(b, w - 1 - ix, iy + 40)).toBe(o.color);
          expect(px(b, ix + 40, iy)).toBe(o.color);
          expect(px(b, ix + 40, h - 1 - iy)).toBe(o.color);
          expect(px(b, ix + 1, iy + 40) === o.color).toBe(false);
        }
        expect(overscanInset(1920, 5)).toBe(48);
        expect(overscanInset(1080, 5)).toBe(27);
      });
    });
  }
  it('cell param changes the grid spacing', () => {
    const b = rasterRects(makeBuf(1920, 1080, '#123456'), layoutGeometry(1920, 1080, 100).ops);
    const gi = geometryInfo(1920, 1080, 100);
    expect(px(b, gi.cx + 100, gi.cy - 33)).toBe(MINOR);
    expect(px(b, gi.cx + 500, gi.cy - 33)).toBe(MAJOR);
  });
  it('manifest documents codes', () => {
    expect(manifest.id).toBe('geometry');
    for (const c of ['#ff0000', '#00ff00', '#0000ff', '#ffffff', '#000000', '#ff8000']) expect(manifest.description).toContain(c);
    expect(manifest.params.map((p) => p.key)).toContain('cell');
  });
});
