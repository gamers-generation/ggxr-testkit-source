// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  GRID_SIZES, MarkerSet, cellX, cellY, counterText, gridLayout, handAngle, litCell, resolveCells,
} from './grid';
import { createFrameSkipGrid } from './index';
import { installTimingEnv } from '../_timing/testenv';
import manifest from './manifest.json';

const HZ120 = 1000 / 120;

describe('litCell', () => {
  it('advances by exactly one cell per frame and wraps', () => {
    for (const n of GRID_SIZES) {
      let prev = litCell(0, n);
      for (let f = 1; f < n * 3; f++) {
        const c = litCell(f, n);
        expect(c).toBe((prev + 1) % n);
        prev = c;
      }
    }
  });
  it('is independent of time: only the frame count matters', () => {
    expect(litCell(130, 120)).toBe(10);
    expect(litCell(0, 60)).toBe(0);
    expect(litCell(-1, 60)).toBe(59);
  });
});

describe('resolveCells', () => {
  it('uses a fixed number when given', () => {
    expect(resolveCells('144', 60, 60)).toBe(144);
    expect(resolveCells(240, 60, 60)).toBe(240);
  });
  it('auto = round(measured), else reported, else 60', () => {
    expect(resolveCells('auto', 119.88, 60)).toBe(120);
    expect(resolveCells('auto', 0, 143.9)).toBe(144);
    expect(resolveCells('auto', 0, 0)).toBe(60);
    expect(resolveCells(undefined, 0, 0)).toBe(60);
  });
});

describe('gridLayout', () => {
  it('holds every cell inside the area with whole pixels', () => {
    for (const n of GRID_SIZES) {
      const l = gridLayout(n, 1805, 637, 58, 410);
      expect(l.cols * l.rows).toBeGreaterThanOrEqual(n);
      for (const v of [l.cols, l.rows, l.pitch, l.size, l.x0, l.y0]) expect(Number.isInteger(v)).toBe(true);
      const last = n - 1;
      expect(cellX(l, last) + l.size).toBeLessThanOrEqual(58 + 1805);
      expect(cellY(l, last) + l.size).toBeLessThanOrEqual(410 + 637);
      expect(cellX(l, 0)).toBeGreaterThanOrEqual(58);
      expect(cellY(l, 0)).toBeGreaterThanOrEqual(410);
      expect(l.size).toBeGreaterThan(8);
    }
  });
  it('gives distinct positions for all cells', () => {
    const l = gridLayout(240, 1805, 637);
    const seen = new Set<string>();
    for (let i = 0; i < 240; i++) seen.add(`${cellX(l, i)},${cellY(l, i)}`);
    expect(seen.size).toBe(240);
  });
});

describe('counter and hand', () => {
  it('counterText pads frame % 1000', () => {
    expect(counterText(7)).toBe('007');
    expect(counterText(120)).toBe('120');
    expect(counterText(1005)).toBe('005');
  });
  it('hand turns once per second of timestamp time', () => {
    expect(handAngle(1000, 1000)).toBe(0);
    expect(handAngle(1250, 1000)).toBeCloseTo(Math.PI / 2);
    expect(handAngle(1500, 1000)).toBeCloseTo(Math.PI);
    expect(handAngle(2000, 1000)).toBeCloseTo(0);
  });
});

describe('MarkerSet', () => {
  it('marks for 1 s then expires once', () => {
    const m = new MarkerSet(10);
    m.mark(3, 100);
    expect(m.active).toBe(1);
    expect(m.isMarked(3, 1099)).toBe(true);
    expect(m.isMarked(3, 1100)).toBe(false);
    const expired: number[] = [];
    m.expire(500, (c) => expired.push(c));
    expect(expired).toEqual([]);
    m.expire(1100, (c) => expired.push(c));
    m.expire(1200, (c) => expired.push(c));
    expect(expired).toEqual([3]);
    expect(m.active).toBe(0);
  });
  it('re-marking extends and does not double count', () => {
    const m = new MarkerSet(5);
    m.mark(1, 0); m.mark(1, 500);
    expect(m.active).toBe(1);
    expect(m.isMarked(1, 1400)).toBe(true);
    m.clear();
    expect(m.active).toBe(0);
  });
  it('ignores out-of-range cells', () => {
    const m = new MarkerSet(5);
    m.mark(9, 0);
    expect(m.active).toBe(0);
  });
});

describe('frame-skip-grid module (fake rAF clock)', () => {
  const area = { l: 58, t: 410, w: 1805, h: 637 }; // 1920x1080 layout
  function setup(params: Record<string, unknown>, hz = 120) {
    const env = installTimingEnv({ hz, params });
    const mod = createFrameSkipGrid();
    mod.mount(env.el, env.ctx);
    return { env, mod };
  }

  it('lights exactly the next cell each frame and darkens the previous one', () => {
    const { env, mod } = setup({ cells: '120' });
    try {
      const lay = gridLayout(120, area.w, area.h, area.l, area.t);
      env.frames(5, HZ120);                // frames 0..4
      env.g.fills.length = 0;
      env.frame(HZ120);                    // frame 5
      const at = (i: number) => env.g.fills.filter((f) => f.x === cellX(lay, i) && f.y === cellY(lay, i) && f.w === lay.size && f.h === lay.size);
      expect(at(5).map((f) => f.style)).toEqual(['#ffffff']);
      expect(at(4).map((f) => f.style)).toEqual(['#202020']);
      env.g.fills.length = 0;
      env.frame(HZ120);                    // frame 6
      expect(at(6).map((f) => f.style)).toEqual(['#ffffff']);
      expect(at(5).map((f) => f.style)).toEqual(['#202020']);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('wraps from the last cell to cell 0', () => {
    const { env, mod } = setup({ cells: '60' }, 60);
    try {
      const lay = gridLayout(60, area.w, area.h, area.l, area.t);
      env.frames(60, 1000 / 60);           // frames 0..59
      env.g.fills.length = 0;
      env.frame(1000 / 60);                // frame 60 -> cell 0
      const white = env.g.fills.filter((f) => f.style === '#ffffff' && f.w === lay.size && f.h === lay.size);
      expect(white).toHaveLength(1);
      expect(white[0].x).toBe(cellX(lay, 0));
      expect(white[0].y).toBe(cellY(lay, 0));
      mod.unmount();
    } finally { env.restore(); }
  });

  it('logs a missed frame, with the same rule as the meter, and shows a red marker on the lit cell', () => {
    const { env, mod } = setup({ cells: '120' });
    try {
      const lay = gridLayout(120, area.w, area.h, area.l, area.t);
      env.frames(150, HZ120);              // frames 0..149 (past the 1 s warm-up)
      env.g.fills.length = 0;
      env.frame(HZ120 * 2);                // frame 150: one skipped vsync
      expect(env.logsOf('missed')).toMatchObject([{ frame: 150, skipped: 1 }]);
      const red = env.g.fills.filter((f) => f.style === '#ff2020');
      expect(red).toHaveLength(1);
      expect(red[0].x).toBe(cellX(lay, 30));
      expect(red[0].y).toBeGreaterThan(cellY(lay, 30));
      mod.unmount();
    } finally { env.restore(); }
  });

  it('keeps advancing cells during warm-up but does not count or mark a startup hitch', () => {
    const { env, mod } = setup({ cells: '120' });
    try {
      env.frames(39, HZ120);
      env.g.fills.length = 0;
      env.frame(33);
      expect(env.g.fills.some((f) => f.style === '#ffffff')).toBe(true);
      env.frames(200, HZ120);
      expect(env.logsOf('missed')).toHaveLength(0);
      expect(env.g.fills.some((f) => f.style === '#ff2020')).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('shows warming up during the first second', () => {
    const { env, mod } = setup({ cells: '120' });
    try {
      env.frames(60, HZ120);
      expect(env.g.texts.some((t) => t.s.startsWith('warming up'))).toBe(true);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('draws no marker for a normal stream and logs nothing', () => {
    const { env, mod } = setup({ cells: '120' });
    try {
      env.frames(500, HZ120);
      expect(env.logsOf('missed')).toHaveLength(0);
      expect(env.g.fills.some((f) => f.style === '#ff2020')).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('auto cells follow the measured Hz once enough frames are in', () => {
    const { env, mod } = setup({ cells: 'auto' }, 60);
    try {
      env.frames(400, HZ120);
      const grid = env.logsOf('grid');
      expect(grid.at(-1)).toMatchObject({ cells: 120, why: 'auto-measured' });
      mod.unmount();
    } finally { env.restore(); }
  });

  it('shows the frame counter digits and a time-based hand without measuring text or resizing', () => {
    const { env, mod } = setup({ cells: '60' }, 60);
    try {
      env.frames(12, 1000 / 60);
      const digits = env.g.texts.map((t) => t.s).filter((s) => /^\d{3}$/.test(s));
      expect(digits.at(-1)).toBe('011');
      expect(env.g.measureCalls).toBe(0);
      expect(env.canvas.widthSets).toBe(1);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('swipes and keys change the grid size; tap resets counts', () => {
    const { env, mod } = setup({ cells: '120' });
    try {
      env.frames(40, HZ120);
      expect(mod.gesture!('swipe-left')).toBe(true);
      expect(env.logsOf('grid').at(-1).cells).toBe(144);
      expect(mod.gesture!('swipe-right')).toBe(true);
      expect(env.logsOf('grid').at(-1).cells).toBe(120);
      expect(mod.key!({ key: 'ArrowLeft' } as KeyboardEvent)).toBe(true);
      expect(env.logsOf('grid').at(-1).cells).toBe(60);
      expect(mod.gesture!('tap')).toBe(true);
      expect(mod.key!({ key: 'z' } as KeyboardEvent)).toBe(false);
      expect(mod.gesture!('swipe-up')).toBe(false);
      mod.update!({ cells: '240' });
      expect(env.logsOf('grid').at(-1).cells).toBe(240);
      mod.unmount();
    } finally { env.restore(); }
  });
});

describe('manifest', () => {
  it('is a motion test with no flash gate, and says why', () => {
    expect(manifest.id).toBe('frame-skip-grid');
    expect(manifest.category).toBe('motion');
    expect(manifest.needs).toContain('motion');
    expect(manifest.needs).not.toContain('flash');
    expect(manifest.description).toMatch(/No flash gate/);
    expect(manifest.params[0].options.map((o) => o.value)).toEqual(['auto', '60', '120', '144', '240']);
  });
});
