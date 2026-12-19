// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { zones, insetPx, CLUSTER_W, CLUSTER_H, layoutSharpness, zoneContent, H_BLOCK_X, V_BLOCK_X } from './layout';
import { makeBuf, rasterRects, px, SIZES } from '../_shared/testbuf';
import type { Op } from '../_shared/ops';
import manifest from './manifest.json';

const shift = (ops: Op[], dx: number, dy: number) =>
  JSON.stringify(ops.map((o) => ('x' in o ? { ...o, x: o.x - dx, y: o.y - dy } : 'cx' in o ? { ...o, cx: o.cx - dx, cy: o.cy - dy } : o)));

describe('edge-sharpness zones', () => {
  for (const [w, h] of SIZES) {
    describe(`${w}x${h}`, () => {
      const inset = insetPx(w, h, 2);
      const zs = zones(w, h, 2);
      it('has 9 zones touching the inset lines, middle ones centred', () => {
        expect(zs).toHaveLength(9);
        expect(zs[0]).toMatchObject({ x: inset, y: inset });
        expect(zs[2].x + zs[2].w).toBe(w - inset);
        expect(zs[6].y + zs[6].h).toBe(h - inset);
        expect(zs[8].x + zs[8].w).toBe(w - inset);
        expect(zs[8].y + zs[8].h).toBe(h - inset);
        expect(zs[4].x).toBe(Math.floor((w - zs[4].w) / 2));
        expect(zs[4].y).toBe(Math.floor((h - zs[4].h) / 2));
        for (const z of zs) { expect(z.x).toBeGreaterThanOrEqual(0); expect(z.x + z.w).toBeLessThanOrEqual(w); expect(z.y + z.h).toBeLessThanOrEqual(h); }
      });
      it('zone content is identical in every zone', () => {
        const ref = shift(zoneContent(zs[0], '#000000', '#ffffff').filter((o) => o.k !== 'text' && o.k !== 'rect'), zs[0].ox, zs[0].oy);
        for (const z of zs) expect(shift(zoneContent(z, '#000000', '#ffffff').filter((o) => o.k !== 'text' && o.k !== 'rect'), z.ox, z.oy)).toBe(ref);
      });
      it('1/2/3 px line pairs are exact in every zone', () => {
        const { ops } = layoutSharpness(w, h, 2, false);
        const b = rasterRects(makeBuf(w, h, '#ff00ff'), ops);
        for (const z of zs) {
          const y0 = z.oy + 24;
          // horizontal 1 px pairs: rows black, white, black, white...
          const hx = z.ox + H_BLOCK_X[0] + 10;
          expect([0, 1, 2, 3, 4, 5].map((i) => px(b, hx, y0 + i))).toEqual(['#000000', '#ffffff', '#000000', '#ffffff', '#000000', '#ffffff']);
          // horizontal 2 px pairs
          const hx2 = z.ox + H_BLOCK_X[1] + 10;
          expect([0, 1, 2, 3, 4, 5, 6, 7].map((i) => px(b, hx2, y0 + i))).toEqual(['#000000', '#000000', '#ffffff', '#ffffff', '#000000', '#000000', '#ffffff', '#ffffff']);
          // vertical 1 px and 3 px pairs
          const vy = y0 + 10;
          expect([0, 1, 2, 3].map((i) => px(b, z.ox + V_BLOCK_X[0] + i, vy))).toEqual(['#000000', '#ffffff', '#000000', '#ffffff']);
          expect([0, 1, 2, 3, 4, 5, 6].map((i) => px(b, z.ox + V_BLOCK_X[2] + i, vy))).toEqual(
            ['#000000', '#000000', '#000000', '#ffffff', '#ffffff', '#ffffff', '#000000']);
          // outline is 1 px grey at the zone edge
          expect(px(b, z.x, z.y + 5)).toBe('#808080');
          expect(px(b, z.x + 1, z.y + 5)).toBe('#ffffff');
        }
      });
      it('zones divide the real screen and corner content touches the inset corners', () => {
        for (const z of zs) {
          expect(z.w).toBeGreaterThanOrEqual(Math.floor(w / 3) - inset);
          expect(z.ox).toBeGreaterThanOrEqual(z.x); expect(z.ox + CLUSTER_W).toBeLessThanOrEqual(z.x + z.w);
          expect(z.oy).toBeGreaterThanOrEqual(z.y); expect(z.oy + CLUSTER_H).toBeLessThanOrEqual(z.y + z.h);
        }
        expect(zs[0]).toMatchObject({ ox: inset, oy: inset });
        expect(zs[2].ox + CLUSTER_W).toBe(w - inset);
        expect(zs[6].oy + CLUSTER_H).toBe(h - inset);
        expect(zs[8].ox + CLUSTER_W).toBe(w - inset);
        expect(zs[8].oy + CLUSTER_H).toBe(h - inset);
        expect(Math.abs(zs[4].ox + CLUSTER_W / 2 - w / 2)).toBeLessThanOrEqual(1);
      });
      it('inset 0 puts corner zones on the physical screen edge', () => {
        const z0 = zones(w, h, 0);
        expect(z0[0]).toMatchObject({ x: 0, y: 0 });
        expect(z0[8].x + z0[8].w).toBe(w);
        expect(z0[8].y + z0[8].h).toBe(h);
      });
    });
  }
  it('dark theme inverts to white on black', () => {
    const { ops } = layoutSharpness(1920, 1080, 2, true);
    const b = rasterRects(makeBuf(1920, 1080, '#ff00ff'), ops);
    const z = zones(1920, 1080, 2)[0];
    expect(px(b, z.ox + H_BLOCK_X[0] + 10, z.y + 24)).toBe('#ffffff');
    expect(px(b, z.ox + H_BLOCK_X[0] + 10, z.y + 25)).toBe('#000000');
  });
  it('manifest documents codes and the inset param', () => {
    expect(manifest.id).toBe('edge-sharpness');
    expect(manifest.params.map((p) => p.key)).toEqual(['inset', 'theme']);
    expect(manifest.description).toContain('#ffffff');
    expect(manifest.description).toContain('(128,128,128)');
  });
});
