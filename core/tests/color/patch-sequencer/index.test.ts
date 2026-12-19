// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  buildSet, colorChecker24, greyscale, hudText, paintPatch, paintSync, parseCustomList, patchesToCsv, primSec,
  saturationSweeps, sanitizeSeq, seqGoTo, seqStart, seqStep, seqTick, windowRect, SURROUND_RGB, MAX_CUSTOM,
} from './patches';
import { Raster, SIZES } from '../raster';
import manifest from './manifest.json';
import mod from './index';

describe('patch data', () => {
  it('greyscale 10% steps: exact codes', () => {
    const g = greyscale(10);
    expect(g).toHaveLength(11);
    expect(g.map((p) => p.rgb.r)).toEqual([0, 26, 51, 77, 102, 128, 153, 179, 204, 230, 255]);
    for (const p of g) expect(p.rgb.g === p.rgb.r && p.rgb.b === p.rgb.r).toBe(true);
  });
  it('greyscale 5% steps: exact codes', () => {
    const g = greyscale(5);
    expect(g).toHaveLength(21);
    expect(g.map((p) => p.rgb.r)).toEqual([0, 13, 26, 38, 51, 64, 77, 89, 102, 115, 128, 140, 153, 166, 179, 191, 204, 217, 230, 242, 255]);
  });
  it('primaries and secondaries at 100% and 75%', () => {
    expect(primSec(100).map((p) => [p.rgb.r, p.rgb.g, p.rgb.b])).toEqual([
      [255, 0, 0], [0, 255, 0], [0, 0, 255], [0, 255, 255], [255, 0, 255], [255, 255, 0],
    ]);
    expect(primSec(75).map((p) => [p.rgb.r, p.rgb.g, p.rgb.b])).toEqual([
      [191, 0, 0], [0, 191, 0], [0, 0, 191], [0, 191, 191], [191, 0, 191], [191, 191, 0],
    ]);
    expect(buildSet('primsec-both')).toHaveLength(12);
  });
  it('ColorChecker has 24 patches with the documented codes', () => {
    const cc = colorChecker24();
    expect(cc).toHaveLength(24);
    expect(cc[0].rgb).toEqual({ r: 115, g: 82, b: 68 });
    expect(cc[18].rgb).toEqual({ r: 243, g: 243, b: 242 });
    expect(cc[23].rgb).toEqual({ r: 52, g: 52, b: 52 });
    for (const p of cc) for (const v of [p.rgb.r, p.rgb.g, p.rgb.b]) expect(Number.isInteger(v) && v >= 0 && v <= 255).toBe(true);
    // documented in the manifest
    expect(manifest.description).toContain('115,82,68');
    expect(manifest.description).toContain('243,243,242');
  });
  it('saturation sweeps interpolate from 75% grey to the 75% primary', () => {
    const s = saturationSweeps();
    expect(s).toHaveLength(24);
    expect(s[0].name).toBe('Red sat 25%');
    expect(s[0].rgb).toEqual({ r: 191, g: 143, b: 143 });
    expect(s[1].rgb).toEqual({ r: 191, g: 96, b: 96 });
    expect(s[2].rgb).toEqual({ r: 191, g: 48, b: 48 });
    expect(s[3].rgb).toEqual({ r: 191, g: 0, b: 0 });
    expect(s[7].rgb).toEqual({ r: 0, g: 191, b: 0 }); // green 100%
    expect(s[23].rgb).toEqual({ r: 191, g: 191, b: 0 }); // yellow 100%
  });
});

describe('custom list parsing', () => {
  it('parses valid lines, short hex and comma names', () => {
    const r = parseCustomList('Skin, test,#ff8000\nWhite,#FFF\n\n// note\nBlue;#0000ff'.replace('Blue;', 'Blue,'));
    expect(r.errors).toEqual([]);
    expect(r.patches).toEqual([
      { name: 'Skin, test', rgb: { r: 255, g: 128, b: 0 } },
      { name: 'White', rgb: { r: 255, g: 255, b: 255 } },
      { name: 'Blue', rgb: { r: 0, g: 0, b: 255 } },
    ]);
  });
  it('accepts ; as separator', () => {
    expect(parseCustomList('a,#000000;b,#ffffff').patches.map((p) => p.name)).toEqual(['a', 'b']);
  });
  it('reports invalid lines with 1-based numbers', () => {
    const r = parseCustomList('ok,#010203\nnocolour\nbad,#12345\n,#ffffff\nx,red');
    expect(r.patches).toHaveLength(1);
    expect(r.errors.map((e) => e.line)).toEqual([2, 3, 4, 5]);
  });
  it('handles non-strings and caps the list', () => {
    expect(parseCustomList(undefined)).toEqual({ patches: [], errors: [] });
    const big = Array.from({ length: MAX_CUSTOM + 5 }, (_, i) => `p${i},#000000`).join('\n');
    const r = parseCustomList(big);
    expect(r.patches).toHaveLength(MAX_CUSTOM);
    expect(r.errors).toHaveLength(1);
  });
  it('custom set falls back to greyscale when empty', () => {
    expect(buildSet('custom', '')).toHaveLength(11);
    expect(buildSet('custom', 'a,#102030')).toHaveLength(1);
  });
});

describe('CSV export', () => {
  it('has the exact header and rows', () => {
    const csv = patchesToCsv([
      { name: 'Grey 50%', rgb: { r: 128, g: 128, b: 128 } },
      { name: 'Red', rgb: { r: 255, g: 0, b: 0 } },
    ]);
    expect(csv).toBe('index,name,r,g,b,hex\n1,Grey 50%,128,128,128,#808080\n2,Red,255,0,0,#ff0000\n');
  });
  it('quotes commas/quotes and neutralises formulas', () => {
    const csv = patchesToCsv([
      { name: 'a,"b"', rgb: { r: 1, g: 2, b: 3 } },
      { name: '=SUM(A1)', rgb: { r: 0, g: 0, b: 0 } },
    ]);
    expect(csv).toBe('index,name,r,g,b,hex\n1,"a,""b""",1,2,3,#010203\n2,\'=SUM(A1),0,0,0,#000000\n');
  });
  it('full ColorChecker export has 25 lines + trailing newline', () => {
    const lines = patchesToCsv(colorChecker24()).split('\n');
    expect(lines).toHaveLength(26);
    expect(lines[25]).toBe('');
  });
});

describe('window geometry', () => {
  it('area fractions at the three resolutions', () => {
    expect(windowRect(1920, 1080, 25)).toEqual({ x: 480, y: 270, w: 960, h: 540 });
    expect(windowRect(3840, 2160, 25)).toEqual({ x: 960, y: 540, w: 1920, h: 1080 });
    expect(windowRect(1920, 1200, 25)).toEqual({ x: 480, y: 300, w: 960, h: 600 });
    for (const [W, H] of SIZES) {
      for (const a of [10, 18, 25]) {
        const r = windowRect(W, H, a);
        expect(Math.abs((r.w * r.h) / (W * H) - a / 100)).toBeLessThan(0.002);
        expect(r.x).toBe(Math.floor((W - r.w) / 2));
        expect(r.y).toBe(Math.floor((H - r.h) / 2));
      }
    }
  });
});

describe('pixel-exact rendering', () => {
  for (const [W, H] of SIZES) {
    it(`full field ${W}x${H}: every pixel is the patch code`, () => {
      const g = new Raster(W, H);
      paintPatch(g, W, H, { r: 12, g: 200, b: 99 }, { mode: 'full', areaPct: 18, surround: 'black' });
      expect(g.imageSmoothingEnabled).toBe(false);
      for (const [x, y] of [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1], [W >> 1, H >> 1]]) {
        expect(g.px(x, y)).toEqual([12, 200, 99]);
      }
    });
    for (const area of [10, 18, 25]) {
      for (const sur of ['black', 'grey50'] as const) {
        it(`window ${area}% on ${sur} at ${W}x${H}: edges exact`, () => {
          const g = new Raster(W, H);
          const rgb = { r: 255, g: 255, b: 255 };
          paintPatch(g, W, H, rgb, { mode: 'window', areaPct: area, surround: sur });
          const r = windowRect(W, H, area);
          const s = SURROUND_RGB[sur];
          const sv: [number, number, number] = [s.r, s.g, s.b];
          expect(g.px(r.x, r.y)).toEqual([255, 255, 255]);
          expect(g.px(r.x + r.w - 1, r.y + r.h - 1)).toEqual([255, 255, 255]);
          expect(g.px(r.x - 1, r.y)).toEqual(sv);
          expect(g.px(r.x, r.y - 1)).toEqual(sv);
          expect(g.px(r.x + r.w, r.y + r.h - 1)).toEqual(sv);
          expect(g.px(r.x + r.w - 1, r.y + r.h)).toEqual(sv);
          expect(g.px(0, 0)).toEqual(sv);
          expect(g.px(W - 1, H - 1)).toEqual(sv);
        });
      }
    }
    it(`sync frame ${W}x${H} is black`, () => {
      const g = new Raster(W, H);
      paintPatch(g, W, H, { r: 255, g: 255, b: 255 }, { mode: 'full', areaPct: 18, surround: 'black' });
      paintSync(g, W, H);
      expect(g.px(W >> 1, H >> 1)).toEqual([0, 0, 0]);
    });
  }
  it('50% grey surround is code 128', () => {
    expect(SURROUND_RGB.grey50).toEqual({ r: 128, g: 128, b: 128 });
  });
});

describe('sequencer state machine', () => {
  const mk = (extra: Partial<Parameters<typeof sanitizeSeq>[0]> = {}) =>
    sanitizeSeq({ count: 3, dwell: 2, syncMs: 0, auto: true, loop: false, ...extra });

  it('clamps dwell >= 1 s and sync <= 500 ms (flash safety)', () => {
    const o = sanitizeSeq({ count: 3, dwell: 0.05, syncMs: 99999, auto: true, loop: true });
    expect(o.dwell).toBe(1);
    expect(o.syncMs).toBe(500);
    expect(sanitizeSeq({ count: 1, dwell: NaN, syncMs: -5, auto: true, loop: true })).toMatchObject({ dwell: 3, syncMs: 0 });
  });
  it('auto-advances and stops at the end without loop', () => {
    const o = mk();
    let s = seqStart(o);
    expect(s.paused).toBe(false);
    s = seqTick(s, 1.9, o);
    expect(s.index).toBe(0);
    s = seqTick(s, 0.2, o);
    expect(s.index).toBe(1);
    s = seqTick(s, 10, o);
    expect(s.index).toBe(2);
    expect(s.paused).toBe(true);
  });
  it('loops', () => {
    const o = mk({ loop: true });
    const s = seqTick(seqStart(o), 6.5, o);
    expect(s.index).toBe(0);
    expect(s.paused).toBe(false);
  });
  it('does not advance when auto is off or paused', () => {
    const o = mk({ auto: false });
    expect(seqTick(seqStart(o), 100, o).index).toBe(0);
    const o2 = mk();
    expect(seqTick({ ...seqStart(o2), paused: true }, 100, o2).index).toBe(0);
  });
  it('sync frame precedes each patch', () => {
    const o = mk({ syncMs: 200 });
    let s = seqStep(seqStart(o), 1, o);
    expect(s).toMatchObject({ index: 1, phase: 'sync' });
    s = seqTick(s, 0.1, o);
    expect(s.phase).toBe('sync');
    s = seqTick(s, 0.15, o);
    expect(s.phase).toBe('show');
    expect(s.remaining).toBeCloseTo(2 - 0.05, 5);
  });
  it('manual step wraps both ways; goTo clamps', () => {
    const o = mk();
    expect(seqStep(seqStart(o), -1, o).index).toBe(2);
    expect(seqStep(seqGoTo(seqStart(o), 2, o), 1, o).index).toBe(0);
    expect(seqGoTo(seqStart(o), 99, o).index).toBe(2);
  });
  it('HUD shows name, index/total, RGB and time', () => {
    const o = mk();
    const t = hudText({ name: 'Grey 50%', rgb: { r: 128, g: 128, b: 128 } }, seqStart(o), o);
    expect(t).toBe('Grey 50%  1/3  RGB 128,128,128  #808080  next in 2.0s');
  });
});

describe('module and manifest', () => {
  it('manifest is valid, category color, no flash need', () => {
    expect(manifest.id).toBe('patch-sequencer');
    expect(manifest.category).toBe('color');
    expect(manifest).not.toHaveProperty('needs');
    expect(manifest.params.find((p) => p.key === 'dwell')!.min).toBeGreaterThanOrEqual(1);
    expect(manifest.description).toContain('CSV');
    expect(manifest.hotkeys).toHaveProperty('E');
  });
  it('gesture mapping', () => {
    expect(typeof mod.gesture).toBe('function');
    expect(mod.gesture!('swipe-up')).toBe(false);
    expect(mod.gesture!('long-press')).toBe(false);
  });
});
