// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { MissTracker } from './missed';
import { HzMeter, WARMUP_FRAMES, fmtHz, hzMismatch, percentDiff } from './hzmeter';
import { keyStep, stepInList, swipeStep, wrap } from './input';
import { installTimingEnv } from './testenv';
import { fitPx, wrapLines } from './stage';

/** Feed a meter with fake intervals starting at frame 1 (frame 0 has dt 0 in the real clock). */
function feed(m: HzMeter, dts: number[], startFrame = 1) {
  const events: ReturnType<HzMeter["push"]>[] = [];
  dts.forEach((dt, i) => { const e = m.push(startFrame + i, dt); if (e) events.push(e); });
  return events;
}

describe('MissTracker', () => {
  it('detects nothing in a steady 60 Hz stream', () => {
    const t = new MissTracker();
    for (let i = 1; i < 300; i++) expect(t.push(i, 16.667)).toBeNull();
    expect(t.total).toBe(0);
    expect(t.period).toBeCloseTo(16.667, 3);
  });
  it('flags dt > 1.5x median with skipped = round(dt/period) - 1', () => {
    const t = new MissTracker();
    for (let i = 1; i < 50; i++) t.push(i, 8.333);
    expect(t.push(50, 8.333 * 1.4)).toBeNull();
    const e = t.push(51, 8.333 * 3);
    expect(e).toEqual({ frame: 51, dt: 8.333 * 3, skipped: 2 });
    expect(t.push(52, 8.333 * 2)).toMatchObject({ skipped: 1 });
    expect(t.total).toBe(3);
    expect(t.events).toBe(2);
  });
  it('needs a few samples before it judges', () => {
    const t = new MissTracker();
    expect(t.push(1, 100)).toBeNull();
  });
  it('ignores zero, negative and NaN intervals', () => {
    const t = new MissTracker();
    expect(t.push(0, 0)).toBeNull();
    expect(t.push(1, -5)).toBeNull();
    expect(t.push(2, Number.NaN)).toBeNull();
  });
  it('reset clears totals', () => {
    const t = new MissTracker();
    for (let i = 1; i < 40; i++) t.push(i, 10);
    t.push(40, 40);
    t.reset();
    expect(t.total).toBe(0);
    expect(t.period).toBe(0);
  });
});

describe('HzMeter', () => {
  it('discards the first 30 frames', () => {
    const m = new HzMeter();
    const events = feed(m, new Array(WARMUP_FRAMES + 20).fill(8.333), 0);
    expect(events).toHaveLength(0);
    // frames 0..29 discarded: 20 + 0 left? frames 30..49 are accepted = 20
    expect(m.samples).toBe(20);
    expect(m.accepts(29)).toBe(false);
    expect(m.accepts(30)).toBe(true);
  });
  it('a stall during warm-up is not counted', () => {
    const m = new HzMeter();
    m.push(5, 500);
    for (let i = 30; i < 200; i++) m.push(i, 16.667);
    expect(m.miss.total).toBe(0);
    expect(m.live().hz).toBeCloseTo(60, 2);
  });
  it('measures 120 Hz and 60 Hz to well under 0.5%', () => {
    for (const hz of [60, 120, 144, 240]) {
      const m = new HzMeter();
      feed(m, new Array(400).fill(1000 / hz), 0);
      expect(Math.abs(m.live().hz - hz) / hz).toBeLessThan(0.0005);
      expect(Math.abs(m.cumulative().hz - hz) / hz).toBeLessThan(0.0005);
    }
  });
  it('is robust to jitter and counts missed frames', () => {
    const m = new HzMeter();
    const dts: number[] = [];
    for (let i = 0; i < 600; i++) dts.push(1000 / 120 + Math.sin(i * 1.7) * 0.4);
    dts[300] = 25;      // 3 refreshes: 2 skipped
    dts[400] = 16.7;    // 2 refreshes: 1 skipped
    const ev = feed(m, dts, 0);
    expect(ev.map((e) => e!.skipped)).toEqual([2, 1]);
    expect(m.miss.total).toBe(3);
    expect(m.live().hz).toBeCloseTo(120, 0);
    expect(m.live().jitterMs).toBeGreaterThan(0.1);
  });
  it('reset restarts the measurement with a short warm-up', () => {
    const m = new HzMeter();
    feed(m, new Array(100).fill(10), 0);
    m.reset(100);
    expect(m.samples).toBe(0);
    expect(m.miss.total).toBe(0);
    expect(m.push(101, 10)).toBeNull();
    expect(m.samples).toBe(0);
    m.push(102, 10);
    expect(m.samples).toBe(1);
  });
  it('keeps the cumulative store bounded', () => {
    const m = new HzMeter();
    feed(m, new Array(40000).fill(5), 0);
    expect(m.total).toBeLessThanOrEqual(30000);
    expect(m.cumulative().hz).toBeCloseTo(200, 3);
  });
});

describe('time-based warm-up', () => {
  it('ignores intervals in the first 1000 ms and at least 30 frames', () => {
    const m = new HzMeter();
    let t = 5000;
    let n = 0;
    for (let f = 0; f < 200; f++) {
      const dt = f === 0 ? 0 : f === 40 ? 33 : 1000 / 120;
      t += dt;
      if (m.push(f, dt, t)) n++;
      if (t - 5000 < 1000) expect(m.warming).toBe(true);
    }
    expect(n).toBe(0);
    expect(m.warming).toBe(false);
    expect(m.samples).toBeLessThanOrEqual(85);
    expect(m.live().hz).toBeCloseTo(120, 1);
  });
  it('slow displays still skip 30 frames', () => {
    const m = new HzMeter();
    let t = 0;
    for (let f = 0; f < 40; f++) { t += 100; m.push(f, f ? 100 : 0, t); }
    expect(m.warming).toBe(false);
    expect(m.samples).toBe(10);
  });
  it('reset does not re-apply the 1 s warm-up', () => {
    const m = new HzMeter();
    let t = 0;
    for (let f = 0; f < 200; f++) { t += 8; m.push(f, f ? 8 : 0, t); }
    m.reset(200);
    t += 8; m.push(201, 8, t);
    t += 8; m.push(202, 8, t);
    expect(m.warming).toBe(false);
    expect(m.samples).toBe(1);
  });
});

describe('text fit helpers', () => {
  it('fitPx shrinks to the budget and wrapLines respects maxChars', () => {
    expect(fitPx(10, 1000, 40)).toBe(40);
    expect(fitPx(100, 620, 40)).toBe(10);
    const lines = wrapLines('one two three four five six', 10);
    expect(lines.every((l) => l.length <= 10)).toBe(true);
    expect(lines.join(' ')).toBe('one two three four five six');
  });
});

describe('hz comparison helpers', () => {
  it('percentDiff', () => {
    expect(percentDiff(119.88, 120)).toBeCloseTo(-0.1, 2);
    expect(percentDiff(60, 0)).toBeNull();
    expect(percentDiff(0, 60)).toBeNull();
  });
  it('hzMismatch warns above 1% only', () => {
    expect(hzMismatch(119.9, 120)).toBe(false);
    expect(hzMismatch(118.7, 120)).toBe(true);
    expect(hzMismatch(60, 120)).toBe(true);
    expect(hzMismatch(60, 0)).toBe(false);
  });
  it('fmtHz shows 2 decimals', () => {
    expect(fmtHz(119.8801)).toBe('119.88');
    expect(fmtHz(0)).toBe('---.--');
  });
});

describe('input helpers', () => {
  it('maps keys and swipes', () => {
    expect(keyStep('ArrowRight')).toBe(1);
    expect(keyStep('ArrowLeft')).toBe(-1);
    expect(keyStep('x')).toBe(0);
    expect(swipeStep('swipe-left')).toBe(1);
    expect(swipeStep('swipe-right')).toBe(-1);
    expect(swipeStep('tap')).toBe(0);
  });
  it('stepInList wraps', () => {
    expect(stepInList([1, 2, 3], 3, 1)).toBe(1);
    expect(stepInList([1, 2, 3], 1, -1)).toBe(3);
    expect(stepInList([1, 2, 3], 99, 1)).toBe(1);
    expect(stepInList([1, 2, 3], 99, -1)).toBe(3);
    expect(wrap(-1, 4)).toBe(3);
  });
});

describe('fake rAF clock', () => {
  it('only advances when asked and installs / removes globals', () => {
    const env = installTimingEnv({ startTime: 0 });
    try {
      let seen = 0;
      requestAnimationFrame((t) => { seen = t; });
      expect(env.pending()).toBe(true);
      env.frame(16.5);
      expect(seen).toBe(16.5);
      expect(env.pending()).toBe(false);
    } finally { env.restore(); }
    expect(typeof (globalThis as any).requestAnimationFrame).not.toBe('function');
  });
});
