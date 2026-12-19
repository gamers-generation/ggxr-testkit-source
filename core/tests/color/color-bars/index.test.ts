// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { BARS_100, BARS_75, NEAR_BLACK, NEAR_WHITE, SKIN_TONES, layoutBars, paintBars, hudText } from './bars';
import { Raster, SIZES } from '../raster';
import manifest from './manifest.json';

const rgbs = (a: { rgb: { r: number; g: number; b: number } }[]) => a.map((x) => [x.rgb.r, x.rgb.g, x.rgb.b]);

describe('data', () => {
  it('100% bars exact codes', () => {
    expect(rgbs(BARS_100)).toEqual([
      [255, 255, 255], [255, 255, 0], [0, 255, 255], [0, 255, 0], [255, 0, 255], [255, 0, 0], [0, 0, 255], [0, 0, 0],
    ]);
  });
  it('75% bars exact codes', () => {
    expect(rgbs(BARS_75)).toEqual([
      [191, 191, 191], [191, 191, 0], [0, 191, 191], [0, 191, 0], [191, 0, 191], [191, 0, 0], [0, 0, 191], [0, 0, 0],
    ]);
  });
  it('skin and near rows are documented in the manifest', () => {
    expect(SKIN_TONES).toHaveLength(8);
    for (const s of SKIN_TONES) expect(manifest.description).toContain(`${s.rgb.r},${s.rgb.g},${s.rgb.b}`);
    expect(manifest.description).toContain(NEAR_BLACK.join(','));
    expect(manifest.description).toContain(NEAR_WHITE.join(','));
    expect(manifest.description).toMatch(/APPROXIMATE/);
    expect(manifest).not.toHaveProperty('needs');
    expect(manifest.category).toBe('color');
  });
});

describe('layout', () => {
  for (const [W, H] of SIZES) {
    it(`cells tile ${W}x${H} exactly (all row combinations)`, () => {
      for (const skin of [true, false]) for (const near of [true, false]) {
        const cells = layoutBars(W, H, { variant: 'bars75', skin, near });
        const area = cells.reduce((a, c) => a + c.w * c.h, 0);
        expect(area).toBe(W * H);
        for (const c of cells) {
          expect([c.x, c.y, c.w, c.h].every(Number.isInteger)).toBe(true);
          expect(c.w).toBeGreaterThan(0);
          expect(c.h).toBeGreaterThan(0);
        }
      }
    });
  }
  it('1920x1080 geometry', () => {
    const cells = layoutBars(1920, 1080, { variant: 'bars100', skin: true, near: true });
    expect(cells).toHaveLength(8 + 8 + 16);
    expect(cells[0]).toMatchObject({ x: 0, y: 0, w: 240, h: 648, row: 'bars' });
    expect(cells[8]).toMatchObject({ x: 0, y: 648, w: 240, h: 216, row: 'skin' });
    expect(cells[16]).toMatchObject({ x: 0, y: 864, w: 120, h: 216, row: 'near' });
  });
});

describe('pixel-exact rendering', () => {
  for (const [W, H] of SIZES) {
    for (const variant of ['bars75', 'bars100'] as const) {
      it(`${variant} ${W}x${H}: key pixels`, () => {
        const g = new Raster(W, H);
        paintBars(g, W, H, { variant, skin: true, near: true });
        expect(g.imageSmoothingEnabled).toBe(false);
        const bars = variant === 'bars75' ? BARS_75 : BARS_100;
        const cells = layoutBars(W, H, { variant, skin: true, near: true });
        // every cell: first and last pixel exact, and pixel just outside differs only at tile borders
        for (const c of cells) {
          const want = [c.rgb.r, c.rgb.g, c.rgb.b];
          expect(g.px(c.x, c.y)).toEqual(want);
          expect(g.px(c.x + c.w - 1, c.y + c.h - 1)).toEqual(want);
        }
        const barCells = cells.filter((c) => c.row === 'bars');
        barCells.forEach((c, i) => expect(g.px(c.x + (c.w >> 1), c.y + (c.h >> 1))).toEqual([bars[i].rgb.r, bars[i].rgb.g, bars[i].rgb.b]));
        // no pixel left unpainted by the black clear: sample a diagonal against the layout
        const skin = cells.filter((c) => c.row === 'skin');
        expect(g.px(skin[0].x + 1, skin[0].y + 1)).toEqual([255, 224, 196]);
        expect(g.px(skin[7].x + skin[7].w - 1, skin[7].y + skin[7].h - 1)).toEqual([60, 38, 30]);
        const near = cells.filter((c) => c.row === 'near');
        expect(g.px(near[1].x, near[1].y)).toEqual([1, 1, 1]);
        expect(g.px(near[15].x + near[15].w - 1, near[15].y + near[15].h - 1)).toEqual([255, 255, 255]);
        // adjacent bar boundary: 1 px each side
        const b = barCells[1];
        expect(g.px(b.x - 1, b.y)).toEqual([bars[0].rgb.r, bars[0].rgb.g, bars[0].rgb.b]);
        expect(g.px(b.x, b.y)).toEqual([bars[1].rgb.r, bars[1].rgb.g, bars[1].rgb.b]);
      });
    }
  }
  it('bars only fill the screen when rows are off', () => {
    const g = new Raster(1920, 1080);
    paintBars(g, 1920, 1080, { variant: 'bars100', skin: false, near: false });
    expect(g.px(0, 1079)).toEqual([255, 255, 255]);
    expect(g.px(1919, 1079)).toEqual([0, 0, 0]);
    expect(g.px(1440, 1079)).toEqual([0, 0, 255]);
  });
  it('HUD text', () => {
    expect(hudText({ variant: 'bars100', skin: false, near: true })).toContain('100% bars');
  });
});
