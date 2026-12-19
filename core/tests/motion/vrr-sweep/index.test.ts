// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { FrameGate, RateCounter, shipX, sweepAt, sweepSteps } from './schedule';
import { createVrrSweep } from './index';
import { installTimingEnv } from '../_timing/testenv';
import manifest from './manifest.json';

/** Count gate-accepted frames over `seconds` of a display refreshing at `hz` (with small timestamp jitter). */
function gated(hz: number, target: number, seconds: number): { count: number; ts: number[] } {
  const period = 1000 / hz;
  const gate = new FrameGate();
  const ts: number[] = [];
  const n = Math.round(hz * seconds);
  for (let i = 0; i < n; i++) {
    const t = 1000 + i * period + Math.sin(i * 1.3) * 0.15;
    if (gate.accept(t, target, period)) ts.push(t);
  }
  return { count: ts.length, ts };
}

describe('sweepSteps', () => {
  it('runs from 48 up to the max Hz', () => {
    expect(sweepSteps(120)).toEqual([48, 60, 72, 90, 100, 120]);
    expect(sweepSteps(60)).toEqual([48, 60]);
    expect(sweepSteps(144)).toEqual([48, 60, 72, 90, 100, 120, 144]);
    expect(sweepSteps(240).at(-1)).toBe(240);
    expect(sweepSteps(119.88).at(-1)).toBe(120);
  });
  it('is sorted and unique', () => {
    for (const hz of [60, 75, 90, 120, 144, 165, 240, 360]) {
      const s = sweepSteps(hz);
      expect(s[0]).toBe(48);
      expect(s.at(-1)).toBe(hz);
      expect([...s].sort((a, b) => a - b)).toEqual(s);
      expect(new Set(s).size).toBe(s.length);
    }
  });
  it('handles a display at or below 48 Hz', () => {
    expect(sweepSteps(30)).toEqual([30]);
    expect(sweepSteps(48)).toEqual([48]);
  });
});

describe('sweepAt', () => {
  const steps = [48, 60, 72];
  it('holds each step for holdMs and loops', () => {
    expect(sweepAt(0, steps, 2000)).toMatchObject({ index: 0, target: 48, stepElapsedMs: 0, stepRemainingMs: 2000 });
    expect(sweepAt(1999, steps, 2000).target).toBe(48);
    expect(sweepAt(2000, steps, 2000)).toMatchObject({ index: 1, target: 60 });
    expect(sweepAt(5000, steps, 2000)).toMatchObject({ index: 2, target: 72, stepElapsedMs: 1000 });
    expect(sweepAt(6000, steps, 2000)).toMatchObject({ index: 0, cycle: 1 });
    expect(sweepAt(-5, steps, 2000).index).toBe(0);
  });
});

describe('FrameGate', () => {
  it('120 Hz display: 60 fps takes every other frame', () => {
    const { count, ts } = gated(120, 60, 2);
    expect(count).toBe(120);
    const gaps = ts.slice(1).map((t, i) => t - ts[i]);
    expect(Math.max(...gaps)).toBeLessThan(17.5);
    expect(Math.min(...gaps)).toBeGreaterThan(15.5);
  });
  it('120 Hz display: 48 fps alternates 2 and 3 refreshes', () => {
    const { count, ts } = gated(120, 48, 2);
    expect(Math.abs(count - 96)).toBeLessThanOrEqual(1);
    const frames = ts.map((t) => Math.round((t - 1000) / (1000 / 120)));
    const gaps = frames.slice(1).map((f, i) => f - frames[i]);
    expect(new Set(gaps)).toEqual(new Set([2, 3]));
  });
  it('hits off-rates like 100 and 72 fps on average', () => {
    expect(Math.abs(gated(120, 100, 2).count - 200)).toBeLessThanOrEqual(1);
    expect(Math.abs(gated(120, 72, 2).count - 144)).toBeLessThanOrEqual(1);
    expect(Math.abs(gated(240, 90, 2).count - 180)).toBeLessThanOrEqual(1);
    expect(Math.abs(gated(60, 48, 2).count - 96)).toBeLessThanOrEqual(1);
  });
  it('a target at or above the display rate passes every frame', () => {
    expect(gated(120, 120, 2).count).toBe(240);
    expect(gated(120, 144, 2).count).toBe(240);
    expect(gated(60, 240, 1).count).toBe(60);
  });
  it('resyncs after a stall instead of bursting', () => {
    const gate = new FrameGate();
    const period = 1000 / 120;
    let t = 0;
    for (let i = 0; i < 20; i++) { t += period; gate.accept(t, 60, period); }
    t += 500; // stall
    let burst = 0;
    for (let i = 0; i < 6; i++) { if (gate.accept(t, 60, period)) burst++; t += period; }
    expect(burst).toBeLessThanOrEqual(4);
    expect(burst).toBeGreaterThanOrEqual(2);
  });
  it('rejects a zero target and can be reset', () => {
    const g = new FrameGate();
    expect(g.accept(0, 0, 8)).toBe(false);
    expect(g.accept(0, 60, 8)).toBe(true);
    g.reset();
    expect(g.accept(1, 10, 8)).toBe(true);
  });
});

describe('RateCounter', () => {
  it('measures the accepted rate', () => {
    const c = new RateCounter(1000);
    const { ts } = gated(120, 48, 3);
    ts.forEach((t) => c.add(t));
    expect(c.rate(ts.at(-1)!)).toBeCloseTo(48, 0);
  });
  it('returns 0 with too few samples and after reset', () => {
    const c = new RateCounter();
    c.add(0); c.add(10);
    expect(c.rate(20)).toBe(0);
    c.add(20); c.add(30);
    expect(c.rate(30)).toBeGreaterThan(0);
    c.reset();
    expect(c.rate(30)).toBe(0);
  });
  it('only looks at the last window', () => {
    const c = new RateCounter(1000);
    for (let i = 0; i < 100; i++) c.add(i * 10);          // 100 fps until 990
    for (let i = 0; i < 30; i++) c.add(5000 + i * 33.333); // 30 fps
    expect(c.rate(5000 + 29 * 33.333)).toBeCloseTo(30, 0);
  });
});

describe('shipX', () => {
  it('moves at the set speed in device pixels and wraps', () => {
    expect(shipX(0, 960, 1920, 100)).toBe(-100);
    expect(shipX(1000, 960, 1920, 100) - shipX(0, 960, 1920, 100)).toBe(960);
    const span = 1920 + 200;
    expect(shipX(span / 960 * 1000, 960, 1920, 100)).toBe(-100);
    for (let t = 0; t < 5000; t += 7) {
      const x = shipX(t, 1920, 1920, 100);
      expect(x).toBeGreaterThanOrEqual(-100);
      expect(x).toBeLessThanOrEqual(1920 + 100);
      expect(Number.isInteger(x)).toBe(true);
    }
  });
});

describe('vrr-sweep module (fake rAF clock)', () => {
  const P120 = 1000 / 120;
  function setup(params: Record<string, unknown>, hz = 120) {
    const env = installTimingEnv({ hz, params });
    const mod = createVrrSweep();
    mod.mount(env.el, env.ctx);
    return { env, mod };
  }
  it('logs target versus measured content fps at the end of each step', () => {
    const { env, mod } = setup({ maxHz: 120 });
    try {
      env.frames(520, P120);               // ~4.3 s: two steps finished
      const l = env.logsOf('vrr');
      expect(l.length).toBeGreaterThanOrEqual(2);
      expect(l[0].target).toBe(48);
      expect(l[0].measured).toBeGreaterThan(44);
      expect(l[0].measured).toBeLessThan(52);
      expect(l[1].target).toBe(60);
      expect(l[1].measured).toBeGreaterThan(56);
      expect(l[1].measured).toBeLessThan(64);
      expect(l[0].displayHz).toBeCloseTo(120, 0);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('shows the VRR notice and the target text', () => {
    const { env, mod } = setup({ maxHz: 120 });
    try {
      env.frames(40, P120);
      const t = env.g.texts.map((x) => x.s);
      expect(t.some((s) => s.includes('No browser API reports VRR state'))).toBe(true);
      expect(t.some((s) => s.startsWith('TARGET 48 fps'))).toBe(true);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('space / tap pauses, swipes step', () => {
    const { env, mod } = setup({ maxHz: 120 });
    try {
      env.frames(20, P120);
      expect(mod.key!({ key: ' ' } as KeyboardEvent)).toBe(true);   // pause
      env.frames(600, P120);               // sweep clock frozen
      env.frames(1, P120);
      expect(env.logsOf('vrr')).toHaveLength(0);
      expect(mod.gesture!('swipe-left')).toBe(true);                // jump to 60
      env.frames(2, P120);
      expect(env.logsOf('vrr').at(-1).target).toBe(48);
      expect(mod.gesture!('swipe-right')).toBe(true);
      env.frames(2, P120);
      expect(env.logsOf('vrr').at(-1).target).toBe(60);
      expect(mod.gesture!('tap')).toBe(true);                       // resume
      expect(mod.gesture!('swipe-up')).toBe(false);
      expect(mod.key!({ key: 'x' } as KeyboardEvent)).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('a stall does not advance the sweep clock', () => {
    const { env, mod } = setup({ maxHz: 120 });
    try {
      env.frames(50, P120);
      env.frame(5000);
      env.frames(5, P120);
      expect(env.logsOf('vrr')).toHaveLength(0);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('does not resize the canvas or measure text while running', () => {
    const { env, mod } = setup({ maxHz: 120 });
    try {
      env.frames(300, P120);
      expect(env.canvas.widthSets).toBe(1);
      expect(env.g.measureCalls).toBe(0);
      mod.unmount();
    } finally { env.restore(); }
  });
});

describe('vrr-sweep text fits and warm-up', () => {
  for (const [w, h] of [[1920, 1080], [1920, 1200], [3840, 2160]] as const) {
    it(`budgets every string at ${w}x${h}`, () => {
      const env = installTimingEnv({ hz: 120, width: w, height: h, params: { maxHz: 120 } });
      const mod = createVrrSweep();
      try {
        mod.mount(env.el, env.ctx);
        env.frames(60, 1000 / 120);
        expect(env.g.texts.some((t) => t.s.startsWith('warming up'))).toBe(true);
        env.frames(240, 1000 / 120);
        for (const t of env.g.texts) {
          const px = Number(/(\d+)px/.exec(t.font)![1]);
          expect(t.x + t.s.length * px * 0.62, t.s).toBeLessThanOrEqual(w);
        }
        mod.unmount();
      } finally { env.restore(); }
    });
  }
});

describe('manifest', () => {
  it('is a visible motion test that documents the missing VRR API', () => {
    expect(manifest.id).toBe('vrr-sweep');
    expect(manifest.category).toBe('motion');
    expect(manifest.needs).toContain('motion');
    expect(manifest.needs).not.toContain('flash');
    expect(manifest.description).toMatch(/NO browser API for VRR state/);
    expect(manifest.description).toMatch(/not hidden/);
  });
});
