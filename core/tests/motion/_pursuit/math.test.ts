// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  BAND_GREYS, Mover, OBJECT_GREYS, bfiBlack, bfiFlickerHz, coincidenceFrames, effectiveSpeed, gcd, hzMismatch, lcm,
  lockedStep, loopX, matrixLayout, paramsForSpeed, shipPolygon, speedFromParams, stepSpeed, stripHeight, syncLayout,
  syncSpan, tickPitch, tickPositions, timePosition, wrap,
} from './math';
import { BG_KINDS, checkerCell, hash2, paintBackground, parseBg, photoValue } from './textures';

const SIZES: [number, number][] = [[1920, 1080], [1920, 1200], [3840, 2160]];

describe('lockedStep', () => {
  it('rounds speed / hz to whole device px', () => {
    expect(lockedStep(960, 120)).toBe(8);
    expect(lockedStep(960, 60)).toBe(16);
    expect(lockedStep(1920, 240)).toBe(8);
    expect(lockedStep(480, 144)).toBe(3);   // 3.33
    expect(lockedStep(960, 144)).toBe(7);   // 6.67
    expect(lockedStep(480, 59.94)).toBe(8); // 8.008
  });
  it('never drops below 1 px and survives bad input', () => {
    expect(lockedStep(10, 240)).toBe(1);
    expect(lockedStep(960, 0)).toBe(16);
    expect(lockedStep(960, NaN)).toBe(16);
    expect(lockedStep(0, 60)).toBe(0);
  });
  it('effective speed is step x hz', () => {
    expect(effectiveSpeed(7, 144)).toBe(1008);
    expect(effectiveSpeed(lockedStep(960, 120), 120)).toBe(960);
  });
});

describe('wrap / timePosition', () => {
  it('wraps into [0, span)', () => {
    expect(wrap(5, 10)).toBe(5);
    expect(wrap(10, 10)).toBe(0);
    expect(wrap(-1, 10)).toBe(9);
    expect(wrap(-21, 10)).toBe(9);
    expect(wrap(7, 0)).toBe(0);
  });
  it('time based position follows elapsed time', () => {
    expect(timePosition(0, 960, 1000, 100000)).toBe(960);
    expect(timePosition(100, 480, 500, 100000)).toBe(340);
    expect(timePosition(0, 960, 2000, 1000)).toBe(920);
    expect(timePosition(0, -480, 1000, 1000)).toBe(520);
  });
});

describe('Mover', () => {
  it('locked: exact integer step per frame and wraps', () => {
    const m = new Mover();
    m.configure({ span: 100, speed: 960, locked: true, hz: 120 }, 0);
    expect(m.step).toBe(8);
    const seen: number[] = [];
    for (let i = 0; i < 14; i++) seen.push(m.next(i * 8.33));
    expect(seen.slice(0, 4)).toEqual([8, 16, 24, 32]);
    expect(seen[11]).toBe(96);
    expect(seen[12]).toBe(4);       // 104 mod 100
    for (const p of seen) expect(Number.isInteger(p)).toBe(true);
  });
  it('locked, leftwards', () => {
    const m = new Mover();
    m.configure({ span: 100, speed: 480, dir: -1, locked: true, hz: 60 }, 0);
    expect(m.next(0)).toBe(92);
  });
  it('time based: uses motion time, not frame count', () => {
    const m = new Mover();
    m.configure({ span: 10000, speed: 960, locked: false, hz: 60 }, 1000);
    expect(m.next(1000 + 16.6667)).toBe(16);
    expect(m.next(1000 + 500)).toBe(480);
    expect(m.next(1000 + 1000)).toBe(960);   // dropped frames do not slow it
  });
  it('setHz rebases without jumping', () => {
    const m = new Mover();
    m.configure({ span: 10000, speed: 960, locked: true, hz: 60 }, 0);
    m.next(0); m.next(0);
    expect(m.pos).toBe(32);
    m.setHz(120, 100);
    expect(m.step).toBe(8);
    expect(m.next(100)).toBe(40);
  });
  it('time mode keeps position across a rebase (pause / speed change)', () => {
    const m = new Mover();
    m.configure({ span: 10000, speed: 960, locked: false, hz: 60 }, 0);
    m.next(500);
    expect(m.px).toBe(480);
    m.configure({ span: 10000, speed: 480, locked: false, hz: 60 }, 500);
    expect(m.next(1500)).toBe(960);
  });
});

describe('speeds', () => {
  it('steps through presets and clamps', () => {
    expect(stepSpeed(480, 1)).toBe(960);
    expect(stepSpeed(960, 1)).toBe(1920);
    expect(stepSpeed(1920, 1)).toBe(1920);
    expect(stepSpeed(480, -1)).toBe(480);
    expect(stepSpeed(1920, -1)).toBe(960);
  });
  it('custom speeds jump to the neighbouring preset', () => {
    expect(stepSpeed(700, 1)).toBe(960);
    expect(stepSpeed(700, -1)).toBe(480);
    expect(stepSpeed(100, -1)).toBe(480);
    expect(stepSpeed(5000, 1)).toBe(1920);
    expect(stepSpeed(5000, -1)).toBe(1920);
  });
  it('params round trip', () => {
    expect(speedFromParams({ speed: '480' })).toBe(480);
    expect(speedFromParams({ speed: 'custom', customSpeed: 720 })).toBe(720);
    expect(speedFromParams({ speed: 'custom', customSpeed: -5 })).toBe(1);
    expect(speedFromParams({})).toBe(960);
    for (const s of [480, 960, 1920, 777]) expect(speedFromParams(paramsForSpeed(s))).toBe(s);
  });
});

describe('hzMismatch', () => {
  it('flags only differences above 1%', () => {
    expect(hzMismatch(120.5, 120)).toBe(false);
    expect(hzMismatch(121.3, 120)).toBe(true);
    expect(hzMismatch(60, 120)).toBe(true);
    expect(hzMismatch(0, 120)).toBe(false);
    expect(hzMismatch(120, 0)).toBe(false);
  });
});

describe('BFI schedule', () => {
  it('half = every other frame, quarter = 1 in 4', () => {
    const half = Array.from({ length: 8 }, (_, i) => bfiBlack(i, 'half'));
    expect(half).toEqual([false, true, false, true, false, true, false, true]);
    const q = Array.from({ length: 8 }, (_, i) => bfiBlack(i, 'quarter'));
    expect(q).toEqual([false, false, false, true, false, false, false, true]);
    expect(bfiBlack(5, 'off')).toBe(false);
  });
  it('flicker rate is Hz/2 or Hz/4', () => {
    expect(bfiFlickerHz(120, 'half')).toBe(60);
    expect(bfiFlickerHz(120, 'quarter')).toBe(30);
    expect(bfiFlickerHz(120, 'off')).toBe(0);
  });
});

describe('persistence matrix layout', () => {
  for (const [w, h] of SIZES) {
    it(`${w}x${h}: 5 x 3 objects, bands tile the area above the strip`, () => {
      const L = matrixLayout(w, h);
      expect(L.objects).toHaveLength(15);
      expect(L.bands).toHaveLength(3);
      expect(L.bands.map((b) => b.bg)).toEqual([...BAND_GREYS]);
      expect(L.bands[0].y).toBe(0);
      for (let i = 1; i < 3; i++) expect(L.bands[i].y).toBe(L.bands[i - 1].y + L.bands[i - 1].h);
      expect(L.bands[2].y + L.bands[2].h).toBe(h - L.strip);
      expect(L.strip).toBe(stripHeight(h));
      for (const o of L.objects) {
        const b = L.bands[o.row];
        expect(o.y).toBeGreaterThanOrEqual(b.y);
        expect(o.y + L.size).toBeLessThanOrEqual(b.y + b.h);
        expect(Number.isInteger(o.y)).toBe(true);
        expect(o.bg).toBe(b.bg);
        expect(o.grey).toBe(OBJECT_GREYS[o.col]);
      }
      // objects in one band are equally spaced and cannot overlap
      const row0 = L.objects.filter((o) => o.row === 0).map((o) => o.phase);
      const gap = row0[1] - row0[0];
      expect(gap).toBeGreaterThan(L.size);
      expect(L.span).toBe(w + L.size);
      for (let i = 2; i < row0.length; i++) expect(Math.abs(row0[i] - row0[i - 1] - gap)).toBeLessThanOrEqual(1);
    });
  }
  it('known 1920x1080 geometry', () => {
    const L = matrixLayout(1920, 1080);
    expect(L.strip).toBe(60);
    expect(L.usable).toBe(1020);
    expect(L.bands.map((b) => b.h)).toEqual([340, 340, 340]);
    expect(L.size).toBe(204);
  });
  it('size param is clamped to the band', () => {
    expect(matrixLayout(1920, 1080, 5000).size).toBe(237);
    expect(matrixLayout(1920, 1080, 4).size).toBe(16);
    expect(matrixLayout(1920, 1080, 100).size).toBe(100);
  });
  it('loopX enters from the left and leaves on the right', () => {
    expect(loopX(0, 0, 2100, 180)).toBe(-180);
    expect(loopX(2099, 0, 2100, 180)).toBe(1919);
    expect(loopX(10, 2090, 2100, 180)).toBe(-180);
  });
  it('ship polygon is a right-pointing chevron inside its box', () => {
    const p = shipPolygon(200);
    expect(p[0]).toEqual([200, 100]);
    for (const [x, y] of p) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(200); expect(y).toBeLessThanOrEqual(200); }
  });
});

describe('sync track', () => {
  it('auto tick pitch is a multiple of the step and at least 32', () => {
    expect(tickPitch(8, 0)).toBe(32);
    expect(tickPitch(16, 0)).toBe(32);
    expect(tickPitch(7, 0)).toBe(35);
    expect(tickPitch(32, 0)).toBe(32);
    expect(tickPitch(40, 0)).toBe(40);
    expect(tickPitch(1, 0)).toBe(32);
  });
  it('explicit pitch is honoured (min 2)', () => {
    expect(tickPitch(8, 50)).toBe(50);
    expect(tickPitch(8, 1)).toBe(2);
  });
  it('coincidence period', () => {
    expect(coincidenceFrames(32, 8)).toBe(4);
    expect(coincidenceFrames(35, 7)).toBe(5);
    expect(coincidenceFrames(50, 8)).toBe(25);
  });
  it('gcd / lcm / span', () => {
    expect(gcd(12, 18)).toBe(6);
    expect(lcm(96, 160)).toBe(480);
    expect(syncSpan(96, 32)).toBe(480);
    expect(syncSpan(96, 35)).toBe(lcm(96, 175));
    expect(syncSpan(96, 32) % (5 * 32)).toBe(0);
  });
  it('tick positions are exactly one pitch apart', () => {
    const t = tickPositions(1920, 32, 5);
    expect(t[0]).toBe(5);
    expect(t.length).toBe(60);
    for (let i = 1; i < t.length; i++) expect(t[i] - t[i - 1]).toBe(32);
    expect(t[t.length - 1]).toBeLessThan(1920);
  });
  for (const [, h] of SIZES) {
    it(`rows tile the area above the strip at height ${h}`, () => {
      const L = syncLayout(h);
      const rows = [L.markers, L.ticks, L.grid, L.checker];
      expect(rows[0].y).toBe(0);
      for (let i = 1; i < 4; i++) expect(rows[i].y).toBe(rows[i - 1].y + rows[i - 1].h);
      expect(L.checker.y + L.checker.h).toBe(h - L.strip);
    });
  }
});

describe('textures', () => {
  it('hash and photo noise are deterministic and in range', () => {
    expect(hash2(3, 4, 1)).toBe(hash2(3, 4, 1));
    expect(hash2(3, 4, 1)).not.toBe(hash2(4, 3, 1));
    let lo = 255, hi = 0;
    for (let y = 0; y < 200; y += 3) for (let x = 0; x < 400; x += 3) {
      const v = photoValue(x, y);
      expect(Number.isInteger(v) && v >= 0 && v <= 255).toBe(true);
      lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
    expect(hi - lo).toBeGreaterThan(150);
    expect(photoValue(123, 456)).toBe(photoValue(123, 456));
  });
  it('parseBg falls back to checker', () => {
    expect(parseBg('photo')).toBe('photo');
    expect(parseBg('nope')).toBe('checker');
    expect(BG_KINDS).toHaveLength(5);
  });
  it('checker cell scales with whole dpr only', () => {
    expect(checkerCell(1)).toBe(24);
    expect(checkerCell(1.5)).toBe(48);
    expect(checkerCell(2)).toBe(48);
  });
  it('paints black / grey / checker with exact codes', () => {
    const run = (kind: 'black' | 'grey' | 'checker') => {
      const fills: [string, number, number, number, number][] = [];
      const g: any = {
        imageSmoothingEnabled: true, fillStyle: '',
        fillRect(x: number, y: number, w: number, h: number) { fills.push([this.fillStyle, x, y, w, h]); },
      };
      paintBackground(g, kind, 96, 48, 1);
      expect(g.imageSmoothingEnabled).toBe(false);
      return fills;
    };
    expect(run('black')).toEqual([['#000000', 0, 0, 96, 48]]);
    expect(run('grey')).toEqual([['#808080', 0, 0, 96, 48]]);
    const c = run('checker');
    expect(c[0]).toEqual(['#000000', 0, 0, 96, 48]);
    const white = c.slice(1);
    expect(white.every((f) => f[0] === '#ffffff')).toBe(true);
    expect(white).toHaveLength(4);                     // 4 x 2 cells of 24 px, half are white
    expect(white.map((f) => [f[1], f[2]])).toEqual([[0, 0], [48, 0], [24, 24], [72, 24]]);
  });
});
