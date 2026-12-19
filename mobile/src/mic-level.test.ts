// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  aWeightDb, calibrationLabel, cWeightDb, DEFAULT_CAL, fft, LevelMeter, msToDb, NOMINAL_OFFSET_DB, offsetFromReference, parseCalibration,
  splFromDbfs, weightedMeanSquare,
} from './mic-level';

const sine = (n: number, f: number, fs: number, amp = 1): Float64Array => Float64Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / fs));

describe('weighting curves', () => {
  it('match the IEC 61672 table values', () => {
    expect(aWeightDb(1000)).toBeCloseTo(0, 1);
    expect(aWeightDb(100)).toBeCloseTo(-19.1, 0);
    expect(aWeightDb(10000)).toBeCloseTo(-2.5, 0);
    expect(cWeightDb(1000)).toBeCloseTo(0, 1);
    expect(cWeightDb(31.5)).toBeCloseTo(-3.0, 0);
    expect(aWeightDb(0)).toBe(-Infinity);
  });
});

describe('fft', () => {
  it('finds a bin-centred tone', () => {
    const n = 64;
    const re = Float64Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * 5 * i) / n));
    const im = new Float64Array(n);
    fft(re, im);
    expect(re[5]).toBeCloseTo(n / 2, 6);
    expect(re[n - 5]).toBeCloseTo(n / 2, 6);
    expect(Math.abs(re[6])).toBeLessThan(1e-9);
  });
  it('refuses sizes that are not powers of two', () => { expect(() => fft(new Float64Array(6), new Float64Array(6))).toThrow(); });
});

describe('weightedMeanSquare', () => {
  const fs = 48000, n = 4096;
  it('a full-scale 1 kHz sine is -3.0 dBFS in Z and A', () => {
    expect(msToDb(weightedMeanSquare(sine(n, 1000, fs), fs, 'Z'))).toBeCloseTo(-3.01, 1);
    expect(msToDb(weightedMeanSquare(sine(n, 1000, fs), fs, 'A'))).toBeCloseTo(-3.01, 1);
  });
  it('A-weighting takes about 19 dB off a 100 Hz tone; Z does not', () => {
    const z = msToDb(weightedMeanSquare(sine(n, 100, fs, 0.1), fs, 'Z'));
    const a = msToDb(weightedMeanSquare(sine(n, 100, fs, 0.1), fs, 'A'));
    expect(z).toBeCloseTo(-23.01, 0);
    expect(z - a).toBeGreaterThan(18);
    expect(z - a).toBeLessThan(20.5);
  });
  it('ignores a DC offset', () => {
    const s = sine(n, 1000, fs, 0.5).map((v) => v + 0.3);
    expect(msToDb(weightedMeanSquare(s, fs, 'Z'))).toBeCloseTo(-9.03, 1);
  });
});

describe('LevelMeter', () => {
  it('energy-averages and keeps the max', () => {
    const m = new LevelMeter();
    expect(m.leqDbfs()).toBe(-Infinity);
    m.add(0.01, 1); m.add(0.0001, 1);
    expect(m.leqDbfs()).toBeCloseTo(msToDb(0.00505), 6);
    expect(m.maxDbfs()).toBeCloseTo(-20, 6);
    m.add(NaN, 1); m.add(1, 0);
    expect(m.duration).toBe(2);
    m.reset();
    expect(m.duration).toBe(0);
  });
});

describe('calibration', () => {
  it('nominal offset comes from the Android CDD level', () => { expect(NOMINAL_OFFSET_DB).toBe(112.4); });
  it('stored values are checked; anything odd falls back to uncalibrated', () => {
    expect(parseCalibration(null)).toEqual(DEFAULT_CAL);
    expect(parseCalibration('{')).toEqual(DEFAULT_CAL);
    expect(parseCalibration('{"offsetDb":500,"calibrated":true}')).toEqual(DEFAULT_CAL);
    expect(parseCalibration('{"offsetDb":118.04,"calibrated":true}')).toEqual({ offsetDb: 118, calibrated: true });
  });
  it('offset from a reference meter', () => {
    expect(offsetFromReference(85, -30)).toBe(115);
    expect(offsetFromReference(5, -30)).toBeNull();
    expect(offsetFromReference(85, -Infinity)).toBeNull();
  });
  it('labels', () => {
    expect(calibrationLabel(DEFAULT_CAL)).toBe('phone mic, uncalibrated');
    expect(calibrationLabel({ offsetDb: 115, calibrated: true })).toBe('phone mic, calibrated (offset 115.0 dB)');
    expect(splFromDbfs(-30, { offsetDb: 115, calibrated: true })).toBe(85);
  });
});
