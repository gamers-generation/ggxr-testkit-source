// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { FrameBuffer } from '../common';
import { COLOURS, layoutBoard, layoutMeasure, paintBoard, paintMeasure } from '../../../fov/pattern';
import { MARKER_CELLS, markerCells } from '../../../fov/markers';
import { detectMarkers } from '../../../fov/detect';
import manifest from './manifest.json';
import mod from './index';

const SIZES: [number, number][] = [[1920, 1080], [1920, 1200], [3840, 2160]];
const { white: WHITE, black: BLACK, grid: GREY } = COLOURS;

describe('fov-camera manifest and module', () => {
  it('is documented', () => {
    expect(manifest.id).toBe('fov-camera');
    expect(manifest.category).toBe('optics');
    expect(manifest.flavor).toBe('both');
    expect(manifest).not.toHaveProperty('needs');
    expect(manifest.params.map((p) => p.key)).toEqual(['view', 'markerPct', 'cols', 'rows']);
    expect(manifest.params[0]).toMatchObject({ type: 'select', default: 'measure' });
    expect(Object.keys(manifest.hotkeys)).toEqual(['T']);
    for (const w of ['#ffffff', '#000000', '#505050', 'camera', 'markers', 'calibration']) expect(manifest.description).toContain(w);
  });
  it('T toggles the view and other keys are ignored', () => {
    expect(mod.key?.({ key: 'T' } as KeyboardEvent)).toBe(true);
    expect(mod.key?.({ key: 't' } as KeyboardEvent)).toBe(true);
    expect(mod.key?.({ key: 'x' } as KeyboardEvent)).toBe(false);
    expect(mod.key?.({ key: 't', ctrlKey: true } as KeyboardEvent)).toBe(false);
  });
});

describe('fov-camera Measure view renders exact pixels', () => {
  for (const [W, H] of SIZES) {
    it(`${W}x${H}`, () => {
      const l = layoutMeasure(W, H, 6);
      const fb = new FrameBuffer(W, H);
      paintMeasure(fb, l);
      expect(fb.imageSmoothingEnabled).toBe(false);
      const c = l.cell, mp = l.markerPx;
      expect(mp).toBe(7 * c);
      expect(mp / Math.min(W, H)).toBeGreaterThan(0.05);
      expect(mp / Math.min(W, H)).toBeLessThan(0.07);
      // outer marker corners are exactly the screen corner pixels
      for (const [x, y] of [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1]]) expect(fb.px(x, y)).toBe(WHITE);
      // and the markers end exactly after 7 cells
      expect(fb.px(mp - 1, 0)).toBe(WHITE);
      expect(fb.px(mp, 0)).toBe(BLACK);
      expect(fb.px(0, mp)).toBe(BLACK);
      expect(fb.px(W - mp - 1, 0)).toBe(BLACK);
      expect(fb.px(W - mp, 0)).toBe(WHITE);
      expect(fb.px(0, H - mp - 1)).toBe(BLACK);
      expect(fb.px(W - mp, H - mp)).toBe(WHITE);
      expect(fb.px(W - mp - 1, H - mp - 1)).toBe(BLACK);
      // every cell of every marker has the dictionary value, white = #ffffff, black = #000000
      for (const m of l.markers) {
        const cells = markerCells(m.id);
        for (let r = 0; r < MARKER_CELLS; r++) for (let q = 0; q < MARKER_CELLS; q++) {
          const want = cells[r * MARKER_CELLS + q] ? WHITE : BLACK;
          for (const [dx, dy] of [[0, 0], [c - 1, 0], [0, c - 1], [c - 1, c - 1], [c >> 1, c >> 1]]) {
            expect(fb.px(m.rect.x + q * c + dx, m.rect.y + r * c + dy), `marker ${m.id} cell ${r},${q}`).toBe(want);
          }
        }
      }
      // centre marker exactly centred (both parities match for these sizes)
      expect(l.centrePx).toEqual({ x: W / 2, y: H / 2 });
      const cm = l.markers[4].rect;
      expect(cm.x).toBe(W - cm.x - mp);
      expect(cm.y).toBe(H - cm.y - mp);
      // edge-midpoint ticks
      expect(fb.px(W / 2 - 1, 0)).toBe(WHITE);
      expect(fb.px(W / 2, 0)).toBe(WHITE);
      expect(fb.px(W / 2 - 2, 0)).toBe(BLACK);
      expect(fb.px(W / 2 + 1, 0)).toBe(BLACK);
      expect(fb.px(W / 2, 2 * c)).not.toBe(WHITE);
      expect(fb.px(0, H / 2)).toBe(WHITE);
      expect(fb.px(W - 1, H / 2 - 1)).toBe(WHITE);
      // reference grid: 1 px lines of #505050 on the middle column / row pitch
      const gx = (W >> 1) + l.gridPitch, gy = ((H >> 1) % l.gridPitch) + 2 * l.gridPitch + 7;
      expect(fb.px(gx, gy)).toBe(GREY);
      expect(fb.px(gx - 1, gy)).toBe(BLACK);
      expect(fb.px(gx + 1, gy)).toBe(BLACK);
      // only the three documented colours exist
      let n = 0;
      for (let i = 0; i < W * H; i++) {
        const v = fb.data[i * 4], g = fb.data[i * 4 + 1], b = fb.data[i * 4 + 2];
        if (v === g && g === b && (v === 0 || v === 255 || v === 0x50)) n++;
      }
      expect(n).toBe(W * H);
      // keep-out: no grid or tick pixel within 2 cells of the corner markers
      expect(fb.count(WHITE, { x: mp, y: 0, w: 2 * c, h: mp + 2 * c })).toBe(0);
      expect(fb.count(GREY, { x: mp, y: 0, w: 2 * c, h: mp + 2 * c })).toBe(0);
      expect(fb.texts.some((t) => t.text.includes(`${W} x ${H}`))).toBe(true);
    });
  }
  it('marker size param scales the markers and keeps the parity', () => {
    for (const pct of [3, 6, 10, 15]) {
      const l = layoutMeasure(1920, 1080, pct);
      expect(l.markerPx).toBe(7 * l.cell);
      expect(l.cell % 2).toBe(0);
      expect(Math.abs(l.markerPx / 1080 - pct / 100)).toBeLessThan(0.02);
    }
  });
  it('the marker finder locates the markers of the real 1920x1080 render to sub-pixel', () => {
    const W = 1920, H = 1080, P = 35;
    const l = layoutMeasure(W, H, 6);
    const fb = new FrameBuffer(W, H);
    paintMeasure(fb, l);
    const PW = W + 2 * P, PH = H + 2 * P;
    const data = new Uint8ClampedArray(PW * PH);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[(y + P) * PW + x + P] = fb.data[(y * W + x) * 4];
    const res = detectMarkers({ width: PW, height: PH, data });
    if (!res.ok) throw new Error(res.reason);
    const want = { tl: [P, P], tr: [P + W, P], bl: [P, P + H], br: [P + W, P + H] } as const;
    for (const k of ['tl', 'tr', 'bl', 'br'] as const) {
      expect(Math.hypot(res.corners[k].x - want[k][0], res.corners[k].y - want[k][1]), k).toBeLessThan(0.25);
    }
    expect(Math.hypot(res.corners.centre!.x - (P + W / 2), res.corners.centre!.y - (P + H / 2))).toBeLessThan(0.25);
  });
});

describe('fov-camera Calibration board renders exact pixels', () => {
  for (const [W, H] of SIZES) {
    it(`${W}x${H}, 9 x 6 inner corners`, () => {
      const l = layoutBoard(W, H, 9, 6);
      const fb = new FrameBuffer(W, H);
      paintBoard(fb, l);
      const s = l.squarePx;
      expect(s).toBeGreaterThan(100);
      expect(l.x0).toBe((W - 10 * s) >> 1);
      expect(l.y0).toBe((H - 7 * s) >> 1);
      expect(l.black).toHaveLength(35);
      expect(fb.px(l.x0, l.y0)).toBe(BLACK);
      expect(fb.px(l.x0 - 1, l.y0)).toBe(WHITE);
      expect(fb.px(l.x0, l.y0 - 1)).toBe(WHITE);
      expect(fb.px(l.x0 + s - 1, l.y0 + s - 1)).toBe(BLACK);
      expect(fb.px(l.x0 + s, l.y0)).toBe(WHITE);
      // every inner corner is a clean 2 x 2 checker
      for (let j = 1; j <= 6; j++) for (let i = 1; i <= 9; i++) {
        const x = l.x0 + i * s, y = l.y0 + j * s;
        const tl = (i - 1 + j - 1) % 2 === 0 ? BLACK : WHITE;
        const tr = tl === BLACK ? WHITE : BLACK;
        expect(fb.px(x - 1, y - 1)).toBe(tl);
        expect(fb.px(x, y - 1)).toBe(tr);
        expect(fb.px(x - 1, y)).toBe(tr);
        expect(fb.px(x, y)).toBe(tl);
      }
      expect(fb.px(l.x0 + 10 * s, l.y0 + 7 * s)).toBe(WHITE);
      expect(fb.count(BLACK)).toBe(35 * s * s);
      expect(fb.count(WHITE)).toBe(W * H - 35 * s * s);
      expect(fb.texts.some((t) => t.text.includes(`One square = ${s} x ${s} device px`))).toBe(true);
    });
  }
});
