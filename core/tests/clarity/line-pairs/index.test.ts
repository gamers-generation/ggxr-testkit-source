// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { layoutLinePairs, quadrants, VIEW_NAMES, TEXT_PAIRS, W, K, RED, BLU, GRN, MAG } from './layout';
import { makeBuf, rasterRects, px, SIZES } from '../_shared/testbuf';
import mod from './index';
import manifest from './manifest.json';

const render = (w: number, h: number, v: number) => rasterRects(makeBuf(w, h, '#123456'), layoutLinePairs(w, h, v).ops);

describe('line-pairs pixel values', () => {
  for (const [w, h] of SIZES) {
    describe(`${w}x${h}`, () => {
      it('checkerboard: (0,0) white, every neighbour black, far corner follows parity', () => {
        const b = render(w, h, 0);
        expect(px(b, 0, 0)).toBe(W);
        expect(px(b, 1, 0)).toBe(K);
        expect(px(b, 0, 1)).toBe(K);
        expect(px(b, 1, 1)).toBe(W);
        expect(px(b, w - 1, h - 1)).toBe((w - 1 + h - 1) % 2 === 0 ? W : K);
        for (let i = 0; i < 40; i++) expect(px(b, 300 + i, 200 + i)).toBe((300 + 200 + 2 * i) % 2 === 0 ? W : K);
      });
      it('line pairs: 1 px and 2 px, horizontal and vertical, per quadrant', () => {
        const b = render(w, h, 1);
        const [q0, q1, q2, q3] = quadrants(w, h);
        expect([0, 1, 2, 3].map((i) => px(b, q0[0] + 7, q0[1] + i))).toEqual([W, K, W, K]);
        expect([0, 1, 2, 3].map((i) => px(b, q1[0] + i, q1[1] + 9))).toEqual([W, K, W, K]);
        expect([0, 1, 2, 3, 4, 5].map((i) => px(b, q2[0] + 5, q2[1] + i))).toEqual([W, W, K, K, W, W]);
        expect([0, 1, 2, 3, 4, 5].map((i) => px(b, q3[0] + i, q3[1] + 5))).toEqual([W, W, K, K, W, W]);
        // horizontal pairs are constant along x, vertical constant along y
        expect(px(b, q0[0] + 100, q0[1])).toBe(W);
        expect(px(b, q1[0] + 1, q1[1] + 400)).toBe(K);
      });
      it('quadrants tile the full surface exactly', () => {
        const qs = quadrants(w, h);
        expect(qs.reduce((a, q) => a + q[2] * q[3], 0)).toBe(w * h);
      });
      it('chroma: exact red/blue columns, rows and checker; full-screen variants', () => {
        const b = render(w, h, 2);
        const [q0, q1, q2] = quadrants(w, h);
        expect([0, 1, 2, 3].map((i) => px(b, q0[0] + i, q0[1] + 3))).toEqual([RED, BLU, RED, BLU]);
        expect([0, 1, 2, 3].map((i) => px(b, q1[0] + 3, q1[1] + i))).toEqual([RED, BLU, RED, BLU]);
        expect(px(b, q2[0], q2[1])).toBe(RED);
        expect(px(b, q2[0] + 1, q2[1])).toBe(BLU);
        expect(px(b, q2[0], q2[1] + 1)).toBe(BLU);
        expect(px(b, q2[0] + 1, q2[1] + 1)).toBe(RED);
        const c = render(w, h, 3);
        expect([px(c, 0, 0), px(c, 1, 0), px(c, w - 2, h - 1), px(c, w - 1, h - 1)]).toEqual([RED, BLU, RED, BLU]);
        const d = render(w, h, 4);
        expect([px(d, 0, 0), px(d, 1, 0), px(d, 0, h - 1)]).toEqual([GRN, MAG, GRN]);
      });
      it('colour text backgrounds are exact blocks', () => {
        const q3 = quadrants(w, h)[3];
        const b = render(w, h, 2);
        expect(px(b, q3[0] + q3[2] - 1, q3[1])).toBe(TEXT_PAIRS[0][1]);
        const texts = layoutLinePairs(w, h, 2).ops.filter((o) => o.k === 'text');
        expect(texts.length).toBe(TEXT_PAIRS.length * 3);
      });
    });
  }
  it('has 5 stepped views, key and gesture support, and documented codes', () => {
    expect(VIEW_NAMES).toHaveLength(5);
    expect(typeof mod.key).toBe('function');
    expect(typeof mod.gesture).toBe('function');
    for (const c of [W, K, RED, BLU, GRN, MAG]) expect(manifest.description).toContain(c);
    expect(manifest).not.toHaveProperty('needs');
  });
});
