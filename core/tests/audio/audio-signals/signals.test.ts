// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  BURST_STARTS, CENTER_GAIN, CHANNEL_LOOP_SEC, CHANNEL_SEG_SEC, calibrate, channelAt, clampLevelDb, DEFAULT_LEVEL_DB, FS,
  logSweepFreq, logSweepPhase, makePinkLoop, makeSweep, mulberry32, pinkNoise, polarityAt, renderChannelId,
  renderPolarity, signalState, SIGNALS,
} from './signals';
import { dbToLin, linToDb, meterFromSamples, meterFill, peak, peakHold, rms } from '../_shared/levels';

const dB = (x: Float32Array) => 20 * Math.log10(rms(x));
const win = (x: Float32Array, a: number, b: number) => x.subarray(Math.round(a * FS), Math.round(b * FS));

describe('levels', () => {
  it('converts dB and linear', () => {
    expect(dbToLin(-20)).toBeCloseTo(0.1, 12);
    expect(linToDb(0.1)).toBeCloseTo(-20, 9);
    expect(linToDb(0)).toBe(-120);
  });
  it('measures rms and peak of a sine', () => {
    const x = new Float32Array(48000).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / 48000));
    const m = meterFromSamples(x);
    expect(m.rmsDb).toBeCloseTo(20 * Math.log10(0.5 / Math.SQRT2), 2);
    expect(m.peakDb).toBeCloseTo(20 * Math.log10(0.5), 2);
    expect(peak(new Float32Array(0))).toBe(0);
    expect(rms(new Float32Array(0))).toBe(0);
  });
  it('maps the meter scale and holds peaks', () => {
    expect(meterFill(-60)).toBe(0);
    expect(meterFill(0)).toBe(1);
    expect(meterFill(-30)).toBeCloseTo(0.5, 9);
    let h = { db: -120, ageMs: 0 };
    h = peakHold(h, -10, 50);
    expect(h.db).toBe(-10);
    h = peakHold(h, -40, 1000);
    expect(h.db).toBe(-10);
    h = peakHold(h, -40, 1000);
    expect(h.db).toBeLessThan(-10);
  });
});

describe('level clamp', () => {
  it('never exceeds -6 dBFS RMS (so peaks stay under 0 dBFS)', () => {
    expect(clampLevelDb(0)).toBe(-6);
    expect(clampLevelDb(10)).toBe(-6);
    expect(clampLevelDb(-100)).toBe(-60);
    expect(clampLevelDb(NaN)).toBe(DEFAULT_LEVEL_DB);
    expect(clampLevelDb(-20)).toBe(-20);
  });
});

describe('pink noise', () => {
  it('is deterministic for a seed and different for another', () => {
    const a = pinkNoise(1000, 5); const b = pinkNoise(1000, 5); const c = pinkNoise(1000, 6);
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(Array.from(a)).not.toEqual(Array.from(c));
    const r = mulberry32(1);
    for (let i = 0; i < 100; i++) { const v = r(); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
  });
  for (const level of [-20, -30, -40]) {
    it(`has RMS ${level} dBFS within +-0.2 dB over 10 s at 48 kHz`, () => {
      const n = makePinkLoop(48000, 10, level, 1);
      expect(n.samples.length).toBe(480000);
      expect(Math.abs(dB(n.samples) - level)).toBeLessThan(0.2);
      expect(Math.abs(n.rmsDb - level)).toBeLessThan(0.2);
      expect(n.peak).toBeLessThanOrEqual(0.999 + 1e-6);
    });
  }
  it('at very high levels the peak ceiling wins and the real RMS is reported', () => {
    const n = makePinkLoop(48000, 10, -6, 1);
    expect(n.limited).toBe(true);
    expect(n.rmsDb).toBeLessThan(-6);
    expect(n.peak).toBeLessThanOrEqual(0.999 + 1e-6);
    expect(Math.abs(dB(n.samples) - n.rmsDb)).toBeLessThan(0.001);
  });
  it('default -20 dBFS is exact and unlimited', () => {
    const n = makePinkLoop(48000, 10, -20, 1);
    expect(n.limited).toBe(false);
    expect(Math.abs(dB(n.samples) + 20)).toBeLessThan(0.001);
  });
  it('limits to the peak ceiling rather than clipping', () => {
    const x = new Float32Array([0, 0, 0, 0, 0, 0, 0, 10]);
    const c = calibrate(x, -6);
    expect(c.limited).toBe(true);
    expect(peak(c.samples)).toBeLessThanOrEqual(0.999 + 1e-6);
  });
  it('has a roughly -3 dB/octave spectrum', () => {
    const x = makePinkLoop(48000, 10, -20, 1).samples;
    const power = (f0: number) => {
      let acc = 0; let n = 0;
      for (let k = 0; k < 24; k++) {
        const f = f0 * (1 + k * 0.01); let re = 0; let im = 0;
        const seg = x.subarray(0, 48000 * 2);
        for (let i = 0; i < seg.length; i += 1) { const a = (2 * Math.PI * f * i) / 48000; re += seg[i] * Math.cos(a); im += seg[i] * Math.sin(a); }
        acc += (re * re + im * im); n++;
      }
      return acc / n;
    };
    const lo = power(200); const hi = power(1600);
    const octaves = 3;
    const slope = (10 * Math.log10(hi / lo)) / octaves;
    expect(slope).toBeGreaterThan(-4.5);
    expect(slope).toBeLessThan(-1.5);
  });
  it('loops without a jump at the seam', () => {
    const x = makePinkLoop(48000, 10, -20, 1).samples;
    const d = new Float32Array(x.length - 1).map((_, i) => x[i + 1] - x[i]);
    const seam = Math.abs(x[0] - x[x.length - 1]);
    expect(seam).toBeLessThan(6 * rms(d));
  });
});

describe('log sweep law', () => {
  it('runs 20 Hz to 20 kHz exponentially', () => {
    expect(logSweepFreq(0, 20, 20, 20000)).toBeCloseTo(20, 9);
    expect(logSweepFreq(20, 20, 20, 20000)).toBeCloseTo(20000, 6);
    expect(logSweepFreq(10, 20, 20, 20000)).toBeCloseTo(Math.sqrt(20 * 20000), 6);
    expect(logSweepFreq(-5, 20, 20, 20000)).toBe(20);
    expect(logSweepFreq(99, 20, 20, 20000)).toBeCloseTo(20000, 6);
  });
  it('spends equal time per octave', () => {
    const T = 20;
    const tOf = (f: number) => (T * Math.log(f / 20)) / Math.log(1000);
    const octave = T / Math.log2(1000);
    expect(tOf(40) - tOf(20)).toBeCloseTo(octave, 9);
    expect(tOf(5120) - tOf(2560)).toBeCloseTo(octave, 9);
    expect(logSweepFreq(octave, T, 20, 20000)).toBeCloseTo(40, 6);
  });
  it('phase derivative equals the instantaneous frequency', () => {
    for (const t of [0.5, 5, 12, 19]) {
      const dt = 1e-6;
      const f = (logSweepPhase(t + dt, 20, 20, 20000) - logSweepPhase(t, 20, 20, 20000)) / dt / (2 * Math.PI);
      expect(f / logSweepFreq(t, 20, 20, 20000)).toBeCloseTo(1, 4);
    }
    expect(logSweepPhase(0, 20, 20, 20000)).toBe(0);
  });
  it('renders at the requested RMS and stays under 0 dBFS', () => {
    const s = makeSweep(FS, 20, 20, 20000, -20, 1);
    expect(s.length).toBe(21 * FS);
    const body = s.subarray(FS, 20 * FS - FS);
    expect(Math.abs(dB(body) + 20)).toBeLessThan(0.3);
    expect(peak(s)).toBeLessThanOrEqual(0.999 + 1e-6);
    expect(peak(s.subarray(20 * FS))).toBe(0); // gap
    expect(peak(makeSweep(FS, 5, 20, 200, -6))).toBeLessThanOrEqual(0.999 + 1e-6);
    expect(peak(makeSweep(FS, 5, 20, 200, +10))).toBeLessThanOrEqual(0.999 + 1e-6); // clamped
  });
  it('rattle sweep stays at or below 200 Hz (zero crossings)', () => {
    const s = makeSweep(FS, 20, 20, 200, -20, 0);
    const lastSec = s.subarray(18 * FS, 19.5 * FS);
    let zc = 0;
    for (let i = 1; i < lastSec.length; i++) if (lastSec[i - 1] < 0 && lastSec[i] >= 0) zc++;
    const f = zc / 1.5;
    expect(f).toBeGreaterThan(130);
    expect(f).toBeLessThan(205);
  });
});

describe('channel ID', () => {
  it('schedules LEFT, RIGHT, BOTH in 3 s segments and loops', () => {
    expect(CHANNEL_LOOP_SEC).toBe(9);
    expect(channelAt(0).label).toBe('LEFT');
    expect(channelAt(2.99).label).toBe('LEFT');
    expect(channelAt(3).label).toBe('RIGHT');
    expect(channelAt(6).label).toBe('BOTH');
    expect(channelAt(9).label).toBe('LEFT');
    expect(channelAt(13.5).tInSeg).toBeCloseTo(1.5, 9);
    expect(channelAt(-1).label).toBe('BOTH');
  });
  it('is hard panned: the other channel is exactly zero', () => {
    const { left, right } = renderChannelId(FS, -20);
    expect(left.length).toBe(9 * FS);
    expect(peak(right.subarray(0, 3 * FS))).toBe(0);
    expect(peak(left.subarray(3 * FS, 6 * FS))).toBe(0);
    expect(peak(left.subarray(0, 3 * FS))).toBeGreaterThan(0.1);
    expect(peak(right.subarray(3 * FS, 6 * FS))).toBeGreaterThan(0.1);
  });
  it('BOTH plays identical samples in both channels at -3 dB each', () => {
    const { left, right } = renderChannelId(FS, -20);
    const l = left.subarray(6 * FS, 9 * FS); const r = right.subarray(6 * FS, 9 * FS);
    expect(Array.from(l.subarray(0, 5000))).toEqual(Array.from(r.subarray(0, 5000)));
    const ref = left.subarray(0, 3 * FS);
    expect(peak(l) / peak(ref)).toBeCloseTo(CENTER_GAIN, 4);
  });
  it('has tone bursts at -20 dBFS RMS and 1, 2, 3 bursts for L, R, BOTH', () => {
    const { left, right } = renderChannelId(FS, -20);
    const burstRms = (x: Float32Array, seg: number, k: number) =>
      dB(win(x, seg * 3 + BURST_STARTS[k] + 0.03, seg * 3 + BURST_STARTS[k] + 0.27));
    expect(Math.abs(burstRms(left, 0, 0) + 20)).toBeLessThan(0.2);
    expect(burstRms(left, 0, 1)).toBeLessThan(-100);
    expect(Math.abs(burstRms(right, 1, 0) + 20)).toBeLessThan(0.2);
    expect(Math.abs(burstRms(right, 1, 1) + 20)).toBeLessThan(0.2);
    expect(burstRms(right, 1, 2)).toBeLessThan(-100);
    expect(Math.abs(burstRms(left, 2, 2) + 20 + 3.01)).toBeLessThan(0.2);
    // clicks exist after the bursts
    expect(peak(win(left, 2.0, 2.01))).toBeGreaterThan(0.05);
    expect(CHANNEL_SEG_SEC).toBe(3);
  });
});

describe('polarity', () => {
  it('alternates every 4 s starting in phase', () => {
    expect(polarityAt(0).state).toBe('in-phase');
    expect(polarityAt(3.999).state).toBe('in-phase');
    expect(polarityAt(4).state).toBe('inverted');
    expect(polarityAt(7.999).state).toBe('inverted');
    expect(polarityAt(8).state).toBe('in-phase');
    expect(polarityAt(12).state).toBe('inverted');
    expect(polarityAt(-3).slot).toBe(0);
  });
  it('renders R = +L in slot 0 and R = -L in slot 1, at the requested RMS', () => {
    const { left, right } = renderPolarity(FS, -20);
    expect(left.length).toBe(8 * FS);
    for (const i of [FS, 2 * FS, 3 * FS + 123]) expect(right[i]).toBe(left[i]);
    for (const i of [5 * FS, 6 * FS, 7 * FS + 123]) expect(right[i]).toBe(-left[i]);
    expect(Math.abs(dB(left) + 20)).toBeLessThan(0.2);
    expect(Math.abs(dB(right) + 20)).toBeLessThan(0.2);
    // dips at slot edges, so no click when the sign flips
    expect(Math.abs(left[4 * FS])).toBeLessThan(0.01);
    expect(Math.abs(left[0])).toBeLessThan(0.01);
  });
});

describe('signalState (on-screen label)', () => {
  const p = { sweepSec: 20, rattleSec: 20 };
  it('shows LEFT / RIGHT / BOTH for channel ID', () => {
    expect(signalState('channel', 1, p).label).toBe('LEFT');
    expect(signalState('channel', 4, p).label).toBe('RIGHT');
    expect(signalState('channel', 7, p).label).toBe('BOTH');
  });
  it('shows the sweep frequency and polarity state', () => {
    expect(signalState('sweep', 0, p).detail).toBe('20 Hz');
    expect(signalState('sweep', 10, p).detail).toBe('632 Hz');
    expect(signalState('sweep', 20.5, p).detail).toBe('gap');
    expect(signalState('rattle', 10, p).detail).toBe('63 Hz');
    expect(signalState('polarity', 1, p).detail).toContain('IN PHASE');
    expect(signalState('polarity', 5, p).detail).toContain('INVERTED');
    expect(signalState('polarity', 9, p).detail).toContain('IN PHASE');
    expect(signalState('pink', 0, p).label).toBe('BOTH');
  });
  it('lists the five built-in signals', () => {
    expect(SIGNALS.map((s) => s.id)).toEqual(['channel', 'sweep', 'rattle', 'pink', 'polarity']);
  });
});
