// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { ClockTracker, estimateClock, estimateClockMinDelay, hostToLocal, localToHost, sampleOffset, sampleRtt, type ClockSample } from './syncclock';

/** Samples with a true offset (host - local) and given one-way delays. */
function mk(trueOffset: number, out: number, back: number, t0 = 1000): ClockSample {
  const t1 = t0 + out + trueOffset;
  const t2 = t1 + 0.1;
  return { t0, t1, t2, t3: t2 - trueOffset + back };
}

describe('syncclock', () => {
  it('offset and rtt of a symmetric sample are exact', () => {
    const s = mk(5000, 3, 3);
    expect(sampleOffset(s)).toBeCloseTo(5000, 6);
    expect(sampleRtt(s)).toBeCloseTo(6, 6);
  });
  it('asymmetry shows up as half the difference', () => {
    expect(sampleOffset(mk(-250, 10, 2))).toBeCloseTo(-250 + 4, 6);
  });
  it('keeps the low-RTT quarter and ignores slow outliers', () => {
    const samples: ClockSample[] = [];
    for (let i = 0; i < 15; i++) samples.push(mk(100, 40 + i, 5)); // slow, biased
    for (let i = 0; i < 5; i++) samples.push(mk(100, 1 + i * 0.1, 1 + i * 0.1)); // fast, symmetric
    const e = estimateClock(samples)!;
    expect(e.samples).toBe(20);
    expect(e.offsetMs).toBeCloseTo(100, 3);
    expect(e.rttMs).toBeLessThan(4);
    expect(e.spreadMs).toBeLessThan(0.01);
  });
  it('handles few and no samples', () => {
    expect(estimateClock([])).toBeNull();
    expect(estimateClock([mk(7, 2, 2)])!.offsetMs).toBeCloseTo(7, 6);
  });
  it('converts both ways', () => {
    expect(localToHost(hostToLocal(12345, 77), 77)).toBe(12345);
    expect(hostToLocal(1000, 250)).toBe(750);
  });
  it('tracker gives an early estimate and reports a full burst', () => {
    const t = new ClockTracker(6);
    t.startBurst();
    for (let i = 0; i < 3; i++) t.add(mk(10, 2, 2));
    expect(t.est).toBeNull();
    t.add(mk(10, 2, 2));
    expect(t.est?.offsetMs).toBeCloseTo(10, 6);
    expect(t.burstDone).toBe(false);
    t.add(mk(10, 2, 2)); t.add(mk(10, 2, 2));
    expect(t.burstDone).toBe(true);
  });
  it('asymmetric 0..20 ms uniform one-way jitter: two bursts of 40 give p95 error under 1 ms', () => {
    let a = 12345;
    const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const errs: number[] = [];
    for (let trial = 0; trial < 200; trial++) {
      const off = (rnd() - 0.5) * 7_200_000;
      const pool = Array.from({ length: 80 }, (_, i) => mk(off, rnd() * 20, rnd() * 20, 1000 + i * 50));
      errs.push(Math.abs(estimateClockMinDelay(pool)!.offsetMs - off));
    }
    errs.sort((x, y) => x - y);
    expect(errs[Math.floor(errs.length * 0.95)]).toBeLessThan(1);
    expect(errs[errs.length - 1]).toBeLessThan(1.5);
  });
});
