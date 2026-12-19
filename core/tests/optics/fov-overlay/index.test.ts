// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { FrameBuffer } from '../common';
import {
  averageReadings, computeFov, fovLinearDeg, fovTangentDeg, loadFov, resultFromReadings, resultLines,
  saveFov, spreadPx, storageKey, tanPerPx, type FovInputs, type StorageLike,
} from './fov';
import {
  COLORS, HANDLE_LONG, HANDLE_THICK, LINE, MIN_FRAME, frameH, frameW, fullFrame, handleRect, hitEdge, nudge, renderFrame, setEdge,
} from './frame';
import manifest from './manifest.json';
import mod from './index';

const DEG = 180 / Math.PI;
const SIZES: [number, number][] = [[1920, 1080], [1920, 1200], [3840, 2160]];

describe('fov maths', () => {
  it('tangent-correct worked example: d=300, w=200, 1920 px screen, 1500 px frame', () => {
    const k = tanPerPx(200, 300, 1500);
    expect(k).toBeCloseTo(200 / 450000, 12);
    const fov = fovTangentDeg(200, 300, 1500, 1920);
    expect(fov).toBeCloseTo(46.2127, 3);
    // identical to 2*atan((screen/frame) * tan(atan(w/2d)))
    expect(fov).toBeCloseTo(2 * Math.atan((1920 / 1500) * Math.tan(Math.atan(200 / 600))) * DEG, 9);
    // naive angle-linear form differs (over-estimates)
    expect(fovLinearDeg(200, 300, 1500, 1920)).toBeCloseTo(47.1935, 3);
    expect(fovLinearDeg(200, 300, 1500, 1920)).toBeGreaterThan(fov);
  });
  it('forms agree when the frame is the whole screen', () => {
    expect(fovTangentDeg(200, 300, 1920, 1920)).toBeCloseTo(fovLinearDeg(200, 300, 1920, 1920), 9);
    expect(fovTangentDeg(200, 300, 1920, 1920)).toBeCloseTo(2 * Math.atan(1 / 3) * DEG, 9);
  });
  it('H/V/D, PPD and equivalent screen', () => {
    const inp: FovInputs = { distanceCm: 300, widthCm: 200, heightCm: 112.5, screenW: 1920, screenH: 1080, viewDistM: 4 };
    const r = computeFov(inp, 1500, 843.75)!;
    expect(r.fovH).toBeCloseTo(46.2127, 3);
    expect(r.fovV).toBeCloseTo(26.9915, 3);
    expect(r.fovD).toBeCloseTo(52.1667, 3);
    expect(r.verticalDerived).toBe(false);
    expect(r.ppd).toBeCloseTo(1920 / 46.2127, 3);
    expect(r.ppdCentre).toBeCloseTo(1 / (Math.atan(200 / 450000) * DEG), 6);
    expect(r.equivalent.widthCm).toBeCloseTo(341.333, 2);
    expect(r.equivalent.heightCm).toBeCloseTo(192, 2);
    expect(r.equivalent.diagIn).toBeCloseTo(154.184, 2);
    expect(r.equivalent.distM).toBe(4);
    expect(resultLines(r, { w: 15.5, h: 8.7 })).toEqual([
      'H 46.2°   V 27.0°   D 52.2°',
      `${r.ppd.toFixed(1)} PPD (centre ${r.ppdCentre.toFixed(1)})`,
      '≈ 154-inch screen at 4 m',
      'Reported size: 15.5 x 8.7 cm (EDID, reported – not measured)',
    ]);
    expect(resultLines(r)).toHaveLength(3);
  });
  it('derives vertical from the horizontal scale when no marker height', () => {
    const r = computeFov({ distanceCm: 300, widthCm: 200, screenW: 1920, screenH: 1080, viewDistM: 4 }, 1500, 800)!;
    expect(r.verticalDerived).toBe(true);
    expect(r.fovV).toBeCloseTo(26.9915, 3);
  });
  it('rejects invalid inputs', () => {
    const base: FovInputs = { distanceCm: 300, widthCm: 200, screenW: 1920, screenH: 1080, viewDistM: 4 };
    expect(computeFov({ ...base, distanceCm: 0 }, 1500, 800)).toBeNull();
    expect(computeFov({ ...base, widthCm: NaN }, 1500, 800)).toBeNull();
    expect(computeFov(base, 0, 800)).toBeNull();
  });
  it('averages three readings', () => {
    const rs = [{ frameW: 1490, frameH: 800 }, { frameW: 1500, frameH: 802 }, { frameW: 1510, frameH: 798 }];
    expect(averageReadings(rs)).toEqual({ frameW: 1500, frameH: 800 });
    expect(spreadPx(rs)).toBe(20);
    const inp: FovInputs = { distanceCm: 300, widthCm: 200, screenW: 1920, screenH: 1080, viewDistM: 4 };
    expect(resultFromReadings(inp, rs)!.fovH).toBeCloseTo(46.2127, 3);
    expect(resultFromReadings(inp, [])).toBeNull();
  });
  it('persists by productCode + resolution', () => {
    expect(storageKey({ productCode: 'VIT0120' }, 1920, 1080)).toBe('ggxr.fov.VIT0120.1920x1080');
    expect(storageKey(undefined, 3840, 1080)).toBe('ggxr.fov.unknown.3840x1080');
    const mem = new Map<string, string>();
    const store: StorageLike = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) };
    const inputs: FovInputs = { distanceCm: 300, widthCm: 200, screenW: 1920, screenH: 1080, viewDistM: 4 };
    const result = computeFov(inputs, 1500, 800)!;
    expect(saveFov(store, 'k', { savedAt: 'x', inputs, readings: [], result })).toBe(true);
    expect(loadFov(store, 'k')!.result.fovH).toBeCloseTo(result.fovH, 9);
    expect(loadFov(store, 'none')).toBeNull();
    expect(saveFov(undefined, 'k', { savedAt: 'x', inputs, readings: [], result })).toBe(false);
  });
});

describe('fov-overlay manifest and module', () => {
  it('is documented', () => {
    expect(manifest.category).toBe('optics');
    expect(manifest.description).toContain('Reported size');
    expect(manifest.description).toContain('atan');
    expect(manifest).not.toHaveProperty('needs');
    expect(manifest.params.map((p) => p.key)).toEqual(['distanceCm', 'markerWidthCm', 'markerHeightCm', 'viewDistM']);
    expect(mod.gesture?.('tap')).toBe(false);
  });
});

describe('frame geometry', () => {
  it('keeps edges integer, ordered and on screen', () => {
    let f = fullFrame(1920, 1080);
    f = setEdge(f, 'left', 100.4, 1920, 1080);
    expect(f.left).toBe(100);
    f = setEdge(f, 'right', 50, 1920, 1080);
    expect(f.right).toBe(100 + MIN_FRAME);
    f = setEdge(f, 'right', 99999, 1920, 1080);
    expect(f.right).toBe(1920);
    f = nudge(f, 'left', -1, 1920, 1080);
    expect(f.left).toBe(99);
    f = nudge(f, 'left', 10, 1920, 1080);
    expect(f.left).toBe(109);
    expect(frameW(f)).toBe(1920 - 109);
    expect(frameH(f)).toBe(1080);
    f = setEdge(f, 'top', -20, 1920, 1080);
    expect(f.top).toBe(0);
  });
  it('hit testing prefers the nearest edge within tolerance', () => {
    const f = { left: 100, right: 900, top: 50, bottom: 650 };
    expect(hitEdge(f, 105, 300, 40)).toBe('left');
    expect(hitEdge(f, 880, 300, 40)).toBe('right');
    expect(hitEdge(f, 400, 60, 40)).toBe('top');
    expect(hitEdge(f, 400, 300, 40)).toBeNull();
  });
  for (const [W, H] of SIZES) {
    it(`renders exact pixels at ${W}x${H}`, () => {
      const fb = new FrameBuffer(W, H);
      const f = { left: 123, right: W - 77, top: 10, bottom: H - 5 };
      renderFrame(fb, W, H, f, 'right');
      expect(fb.imageSmoothingEnabled).toBe(false);
      // outer frame width is right-left; line thickness LINE inside the outer edges
      const y = 300;
      expect(fb.px(f.left - 1, y)).toBe(COLORS.bg);
      expect(fb.px(f.left, y)).toBe(COLORS.line);
      expect(fb.px(f.left + LINE - 1, y)).toBe(COLORS.line);
      expect(fb.px(f.left + LINE, y)).toBe(COLORS.bg);
      expect(fb.px(f.right - 1, y)).toBe(COLORS.line);
      expect(fb.px(f.right - LINE, y)).toBe(COLORS.line);
      expect(fb.px(f.right - LINE - 1, y)).toBe(COLORS.bg);
      expect(fb.px(f.right, y)).toBe(COLORS.bg);
      expect(fb.px(500, f.top)).toBe(COLORS.line);
      expect(fb.px(500, f.top - 1)).toBe(COLORS.bg);
      expect(fb.px(500, f.bottom - 1)).toBe(COLORS.line);
      expect(fb.px(500, f.bottom)).toBe(COLORS.bg);
      // handles: left yellow, right (active) green, exact size
      const hl = handleRect(f, 'left'), hr = handleRect(f, 'right');
      expect(hl.w).toBe(HANDLE_THICK);
      expect(hl.h).toBe(HANDLE_LONG);
      expect(fb.px(hl.x, hl.y)).toBe(COLORS.handle);
      expect(fb.px(hl.x + hl.w - 1, hl.y + hl.h - 1)).toBe(COLORS.handle);
      expect(fb.px(hl.x + hl.w, hl.y)).toBe(COLORS.bg);
      expect(fb.px(hr.x, hr.y)).toBe(COLORS.active);
      expect(fb.px(hr.x + hr.w - 1, hr.y + hr.h - 1)).toBe(COLORS.active);
    });
    it(`full-screen frame at ${W}x${H} measures W x H`, () => {
      const f = fullFrame(W, H);
      expect(frameW(f)).toBe(W);
      expect(frameH(f)).toBe(H);
      const fb = new FrameBuffer(W, H);
      renderFrame(fb, W, H, f, 'left');
      expect(fb.px(0, 300)).toBe(COLORS.line);
      expect(fb.px(W - 1, 300)).toBe(COLORS.line);
      expect(fb.px(W >> 1, H >> 1)).toBe(COLORS.bg);
    });
  }
});
