// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { layoutCA, gridOffsets, lattice, WHITE, BLACK, RADIAL_COUNT, CROSS_LATTICE, DOT_LATTICE } from './ca';
import { makeBuf, rasterRects, px, SIZES } from '../_shared/testbuf';
import mod from './index';
import manifest from './manifest.json';

describe('gridOffsets', () => {
  it('is increasing, spaced >= 3 px, and denser toward the edge', () => {
    for (const half of [539, 959, 1079, 1919]) {
      const o = gridOffsets(half, 48);
      const gaps = o.map((v, i) => v - (i ? o[i - 1] : 0));
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(3);
      expect(o[o.length - 1]).toBeLessThanOrEqual(half);
      const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
      expect(avg(gaps.slice(0, 4))).toBeGreaterThan(avg(gaps.slice(-4)) * 2);
      expect(gaps[0]).toBeGreaterThan(40); // about the requested centre spacing
    }
  });
  it('smaller spacing gives more lines', () => {
    expect(gridOffsets(959, 24).length).toBeGreaterThan(gridOffsets(959, 96).length);
  });
});

describe('chromatic-aberration pixel values', () => {
  for (const [w, h] of SIZES) {
    describe(`${w}x${h}`, () => {
      for (const view of [0, 1]) {
        const fg = view === 0 ? WHITE : BLACK, bg = view === 0 ? BLACK : WHITE;
        const { ops } = layoutCA(w, h, view, 48);
        const b = rasterRects(makeBuf(w, h, '#ff00ff'), ops);
        const cx = Math.floor(w / 2), cy = Math.floor(h / 2);

        it(`view ${view}: only exact ${fg}/${bg}`, () => {
          for (let y = 0; y < h; y += 5) for (let x = 0; x < w; x += 7) {
            const c = px(b, x, y);
            expect(c === fg || c === bg, c).toBe(true);
          }
        });
        it(`view ${view}: grid lines are exactly 1 px, mirrored about the centre`, () => {
          const o = gridOffsets(w - 1 - cx, 48);
          const y = cy - 9; // away from crosshair plates, dots plates and labels
          const probeY = [y, y + 1].find((yy) => !(layoutCA(w, h, view, 48).ops.some(() => false))) as number;
          for (const off of o.slice(0, 6)) {
            expect(px(b, cx + off, probeY)).toBe(fg);
            expect(px(b, cx - off, probeY)).toBe(fg);
            expect(px(b, cx + off + 1, probeY)).toBe(bg);
            expect(px(b, cx - off - 1, probeY)).toBe(bg);
          }
          expect(px(b, cx, probeY)).toBe(fg);
          expect(px(b, cx - 1, probeY)).toBe(bg);
          expect(px(b, cx + 1, probeY)).toBe(bg);
        });
        it(`view ${view}: crosshairs, dots and the 45 degree radial line are exact`, () => {
          for (const [x, y] of lattice(w, h, CROSS_LATTICE.nx, CROSS_LATTICE.ny)) {
            expect(px(b, x, y)).toBe(fg);
            expect(px(b, x + 10, y)).toBe(fg);
            expect(px(b, x - 10, y)).toBe(fg);
            expect(px(b, x, y + 10)).toBe(fg);
            expect(px(b, x + 11, y)).toBe(bg);
            expect(px(b, x + 5, y + 5)).toBe(bg);
          }
          for (const [x, y] of lattice(w, h, DOT_LATTICE.nx, DOT_LATTICE.ny)) {
            expect(px(b, x - 1, y - 1)).toBe(fg);
            expect(px(b, x + 1, y + 1)).toBe(fg);
            expect(px(b, x + 2, y)).toBe(bg);
            expect(px(b, x, y - 2)).toBe(bg);
          }
          expect(RADIAL_COUNT % 8).toBe(0);
          // 45 degrees: k = 3 of 24 -> exact diagonal; sample away from plates
          const diag = [100, 101, 102, 103].map((k) => px(b, cx + k, cy + k));
          expect(diag).toEqual([fg, fg, fg, fg]);
          // and it is 1 px thick on that diagonal
          expect(px(b, cx + 101, cy + 103)).toBe(bg);
        });
      }
    });
  }
  it('is a pattern of Geometry with stepping handlers and documented codes', () => {
    expect(typeof mod.key).toBe('function');
    expect(typeof mod.gesture).toBe('function');
    expect(manifest.description).toContain('#ffffff');
    expect(manifest.description).toContain('#000000');
    expect(manifest.params.map((p) => p.key)).toEqual(['pattern', 'cell', 'spacing']);
  });
});
