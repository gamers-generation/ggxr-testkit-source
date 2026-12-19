// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import {
  clampRate, decideDrift, DriftStats, loopPosition, nudgeRate, perfToAudioTime, PhaseSync, planAudioStart, wrapDrift,
  type SyncEl,
} from './phase';

describe('loopPosition', () => {
  it('is negative before t0', () => expect(loopPosition(900, 1000, 10, true)).toBeCloseTo(-0.1));
  it('wraps when looping', () => expect(loopPosition(1000 + 25000, 1000, 10, true)).toBeCloseTo(5));
  it('clamps when not looping', () => expect(loopPosition(1000 + 25000, 1000, 10, false)).toBe(10));
  it('unknown duration passes elapsed', () => expect(loopPosition(3000, 1000, NaN, true)).toBe(2));
});

describe('wrapDrift', () => {
  it('plain', () => expect(wrapDrift(5.2, 5, 10, true)).toBeCloseTo(0.2));
  it('wraps across the loop point', () => {
    expect(wrapDrift(0.1, 9.9, 10, true)).toBeCloseTo(0.2);
    expect(wrapDrift(9.9, 0.1, 10, true)).toBeCloseTo(-0.2);
  });
  it('no wrap when not looping', () => expect(wrapDrift(0.1, 9.9, 10, false)).toBeCloseTo(-9.8));
});

describe('decideDrift', () => {
  const f = 1 / 30;
  it('none within half a frame', () => expect(decideDrift(0.01, f).kind).toBe('none'));
  it('nudge beyond a frame, slows when ahead', () => {
    const a = decideDrift(0.1, f);
    expect(a.kind).toBe('nudge'); expect(a.rate).toBeLessThan(1);
    expect(decideDrift(-0.1, f).rate).toBeGreaterThan(1);
  });
  it('seek at 1 s or more', () => {
    expect(decideDrift(1, f)).toEqual({ kind: 'seek', rate: 1 });
    expect(decideDrift(-3, f).kind).toBe('seek');
  });
  it('0.999 s still nudges', () => expect(decideDrift(0.999, f).kind).toBe('nudge'));
  it('hysteresis between half and one frame', () => {
    expect(decideDrift(0.025, f, 1).kind).toBe('none');
    expect(decideDrift(0.025, f, 1.02).kind).toBe('nudge');
  });
});

describe('rate clamping', () => {
  it('clamps to +/-5%', () => {
    expect(clampRate(2)).toBeCloseTo(1.05); expect(clampRate(0.5)).toBeCloseTo(0.95); expect(clampRate(NaN)).toBe(1);
    expect(nudgeRate(0.9)).toBeCloseTo(0.95); expect(nudgeRate(-0.9)).toBeCloseTo(1.05);
  });
});

describe('audio time mapping', () => {
  it('uses getOutputTimestamp when valid', () => {
    expect(perfToAudioTime(2000, { contextTime: 5, performanceTime: 1000 }, { currentTime: 0, nowPerfMs: 0 })).toBeCloseTo(6);
  });
  it('falls back to currentTime and output latency', () => {
    expect(perfToAudioTime(1500, { contextTime: 0, performanceTime: 0 }, { currentTime: 10, nowPerfMs: 1000, outputLatencySec: 0.02 })).toBeCloseTo(10.48);
    expect(perfToAudioTime(1500, null, { currentTime: 10, nowPerfMs: 1000 })).toBeCloseTo(10.5);
  });
  it('plans future and past starts', () => {
    expect(planAudioStart(10, 10.5, 20)).toEqual({ when: 10.5, offset: 0 });
    const p = planAudioStart(10, 9, 4);
    expect(p.when).toBe(10); expect(p.offset).toBeCloseTo(1);
  });
});

describe('DriftStats', () => {
  it('takes and resets', () => {
    const s = new DriftStats(); s.add(0.01); s.add(-0.03); s.seek();
    expect(s.take()).toEqual({ maxAbsMs: 30, seeks: 1 });
    expect(s.take()).toEqual({ maxAbsMs: 0, seeks: 0 });
  });
});

function fakeEl(over: Partial<SyncEl> = {}): SyncEl & { plays: number } {
  const e: any = { currentTime: 0, duration: 10, playbackRate: 1, paused: true, loop: true, plays: 0,
    play() { e.paused = false; e.plays++; return Promise.resolve(); }, pause() { e.paused = true; }, ...over };
  return e;
}

describe('PhaseSync', () => {
  it('waits for a future t0, then plays from the exact position', () => {
    vi.useFakeTimers();
    let now = 0;
    const el = fakeEl({ currentTime: 3 });
    const s = new PhaseSync(el, { t0Ms: 100, now: () => now });
    s.start();
    expect(el.paused).toBe(true); expect(el.currentTime).toBe(0);
    now = 100; vi.advanceTimersByTime(100);
    expect(el.plays).toBe(1); expect(el.currentTime).toBeCloseTo(0);
    s.stop(); vi.useRealTimers();
  });
  it('joins mid-stream when t0 passed (loop aware)', () => {
    vi.useFakeTimers();
    const el = fakeEl();
    const s = new PhaseSync(el, { t0Ms: 0, now: () => 23500 });
    s.start();
    expect(el.currentTime).toBeCloseTo(3.5); expect(el.plays).toBe(1);
    s.stop(); vi.useRealTimers();
  });
  it('nudges, seeks, and logs drift stats', () => {
    vi.useFakeTimers();
    let now = 5000;
    const log = vi.fn();
    const el = fakeEl({ paused: false, currentTime: 5.2 });
    const s = new PhaseSync(el, { t0Ms: 0, now: () => now, log });
    expect(s.tick()?.kind).toBe('nudge'); expect(el.playbackRate).toBeLessThan(1);
    el.currentTime = 7;
    expect(s.tick()?.kind).toBe('seek'); expect(el.currentTime).toBeCloseTo(5); expect(el.playbackRate).toBe(1);
    expect(s.stats.seeks).toBe(1);
    s.start(); // t0 passed: begins ticking and logging
    vi.advanceTimersByTime(10000);
    expect(log).toHaveBeenCalledWith('sync-drift', expect.objectContaining({ seeks: expect.any(Number) }));
    s.stop(); vi.useRealTimers();
  });
});
