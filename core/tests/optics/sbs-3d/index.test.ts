// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { FrameBuffer } from '../common';
import {
  EYE_COLOR, LAYERS, eyeLayout, labelBox, glyphRects, halves, layerDisparity, layerX, renderSbs, type Mode,
} from './geometry';
import manifest from './manifest.json';
import mod from './index';

const SIZES: [number, number][] = [[1920, 1080], [1920, 1200], [3840, 2160], [3840, 1080], [1921, 1080]];
const MODES2: Mode[] = ['full', 'half'];

function draw(W: number, H: number, mode: Mode, swap = false): FrameBuffer {
  const fb = new FrameBuffer(W, H);
  renderSbs(fb, W, H, { mode, disparity: 6, swap });
  expect(fb.imageSmoothingEnabled).toBe(false);
  return fb;
}

describe('sbs-3d manifest', () => {
  it('documents codes', () => {
    expect(manifest.category).toBe('optics');
    for (const c of ['#ff8000', '#00a0ff', '#808080', '#000000']) expect(manifest.description).toContain(c);
    expect(manifest).not.toHaveProperty('needs');
    expect(mod.gesture?.('swipe-up')).toBe(false);
  });
});

describe('sbs-3d geometry', () => {
  it('halves are exactly half the width; odd widths leave a 1 px seam', () => {
    expect(halves(1920)).toMatchObject({ ew: 960, left: { x: 0, w: 960 }, right: { x: 960, w: 960 }, seam: null });
    expect(halves(3840).right.x).toBe(1920);
    const o = halves(1921);
    expect(o.ew).toBe(960);
    expect(o.right.x).toBe(961);
    expect(o.seam).toMatchObject({ x: 960, w: 1 });
  });
  it('disparity convention d = xR - xL', () => {
    for (let k = 0; k < LAYERS; k++) {
      const d = layerDisparity(k, 6);
      expect(layerX('R', k, 6, 100) - layerX('L', k, 6, 100)).toBe(d);
    }
    expect([0, 1, 2, 3, 4].map((k) => layerDisparity(k, 6))).toEqual([-12, -6, 0, 6, 12]);
    // odd disparity keeps exact difference
    expect(layerX('R', 3, 5, 50) - layerX('L', 3, 5, 50)).toBe(5);
  });
  it('R glyph has a stem, top bar and bowl', () => {
    const r = glyphRects('R', 0, 0, 100, 200, 10, 10);
    expect(r[0]).toEqual({ x: 0, y: 0, w: 10, h: 200 });
    expect(r.length).toBeGreaterThan(5);
  });
});

for (const [W, H] of SIZES) {
  for (const mode of MODES2) {
    describe(`sbs-3d ${W}x${H} ${mode}`, () => {
      const hv = halves(W);
      const ew = hv.ew;
      const L = eyeLayout(ew, H, mode);
      it('eye letters: L stem in left half, R stem in right half, exact colours', () => {
        const fb = draw(W, H, mode);
        const l = L.letter;
        expect(fb.px(l.x, l.y)).toBe(EYE_COLOR.L);
        expect(fb.px(l.x, l.y + l.h - 1)).toBe(EYE_COLOR.L);
        expect(fb.px(l.x + l.tx, l.y + 1)).toBe('#000000'); // right of the L stem
        expect(fb.px(hv.right.x + l.x, l.y)).toBe(EYE_COLOR.R);
        expect(fb.px(hv.right.x + l.x + l.w - 1, l.y)).toBe(EYE_COLOR.R); // R top bar spans full width
        // no L colour in the right half and vice versa
        expect(fb.count(EYE_COLOR.L, { x: hv.right.x, y: 0, w: ew, h: H })).toBe(0);
        expect(fb.count(EYE_COLOR.R, { x: 0, y: 0, w: ew, h: H })).toBe(0);
      });
      it('swap exchanges the eye images', () => {
        const fb = draw(W, H, mode, true);
        expect(fb.px(L.letter.x, L.letter.y)).toBe(EYE_COLOR.R);
        expect(fb.px(hv.right.x + L.letter.x, L.letter.y)).toBe(EYE_COLOR.L);
      });
      it('half frames: 1 px outline on exactly the half edges, seam black', () => {
        const fb = draw(W, H, mode);
        expect(fb.px(0, 0)).toBe('#808080');
        expect(fb.px(ew - 1, H - 1)).toBe('#808080');
        expect(fb.px(hv.right.x, 0)).toBe('#808080');
        expect(fb.px(W - 1, H - 1)).toBe('#808080');
        expect(fb.px(1, 1)).toBe('#000000');
        if (W % 2) for (let y = 0; y < H; y += 97) expect(fb.px(ew, y)).toBe('#000000');
        else expect(fb.px(ew - 1, 5)).toBe('#808080');
      });
      it('depth layers: widths, positions and disparity exact in each half', () => {
        const fb = draw(W, H, mode);
        for (let k = 0; k < LAYERS; k++) {
          const d = layerDisparity(k, 6);
          const xl = L.layerBase[k] - Math.floor(d / 2);
          const xr = xl + d;
          const y = L.layerSize.y + 1;
          const w = L.layerSize.w;
          expect(fb.px(xl, y)).toBe('#ffffff');
          expect(fb.px(xl + w - 1, y)).toBe('#ffffff');
          expect(fb.px(xl - 1, y)).toBe('#000000');
          expect(fb.px(xl + w, y)).toBe('#000000');
          expect(fb.px(hv.right.x + xr, y)).toBe('#ffffff');
          expect(fb.px(hv.right.x + xr + w - 1, y)).toBe('#ffffff');
          expect(fb.px(hv.right.x + xr - 1, y)).toBe('#000000');
          expect(fb.px(hv.right.x + xr + w, y)).toBe('#000000');
          expect(xr - xl).toBe(d);
        }
        expect(L.layerSize.w).toBe(mode === 'half' ? Math.round(L.layerSize.h * 0.5) : L.layerSize.h);
        // texts include the labelled disparities
        const texts = fb.texts.map((t) => t.text);
        expect(texts).toContain('0 screen');
        expect(texts).toContain('+12 behind');
        expect(texts).toContain('-12 front');
      });
      it('convergence cross is at the same relative x in both halves', () => {
        const fb = draw(W, H, mode);
        const c = L.cross;
        const xv = c.cx - Math.floor(c.tx / 2);
        expect(fb.px(xv, c.cy - c.ay)).toBe('#ffffff');
        expect(fb.px(hv.right.x + xv, c.cy - c.ay)).toBe('#ffffff');
        expect(fb.px(c.cx - c.ax, c.cy)).toBe('#ffffff');
        expect(fb.px(c.cx + c.ax, c.cy)).toBe('#000000'); // arm ends exclusive: width 2*ax
        expect(fb.px(hv.right.x + c.cx - c.ax, c.cy)).toBe('#ffffff');
      });
      it('reference circle is round (full) or squeezed 2:1 (half)', () => {
        const c = L.circle;
        expect(c.rx).toBe(mode === 'half' ? Math.max(2, Math.round(c.ry * 0.5)) : c.ry);
        const fb = draw(W, H, mode);
        // topmost row of the ring at the centre column is grey
        expect(fb.px(c.cx, c.cy - c.ry)).toBe('#808080');
        expect(fb.px(hv.right.x + c.cx, c.cy - c.ry)).toBe('#808080');
      });
    });
  }
}

describe('sbs-3d label clearance', () => {
  const rows: [number, number][] = [[1920, 1080], [3840, 1080], [3840, 2160]];
  for (const [W, H] of rows) for (const mode of MODES2) for (const step of [6, 20]) {
    it(`labels keep >= 8 px clearance ${W}x${H} ${mode} step ${step}`, () => {
      const ew = halves(W).ew;
      const L = eyeLayout(ew, H, mode);
      const boxes = [0, 1, 2, 3, 4].map((k) => labelBox(L, k, step));
      for (const b of boxes) {
        expect(b.x).toBeGreaterThanOrEqual(8);
        expect(b.x + b.w).toBeLessThanOrEqual(ew - 8);
      }
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        const hGap = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
        const vGap = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
        expect(Math.max(hGap, vGap)).toBeGreaterThanOrEqual(8);
      }
    });
  }
});
