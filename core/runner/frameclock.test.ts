// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { estimateHz, median, IntervalWindow } from './frameclock';

describe('frameclock', () => {
  it('median', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBe(0);
  });
  it('60 Hz with jitter', () => {
    const p = 1000 / 60;
    const xs = Array.from({ length: 600 }, (_, i) => p + (i % 2 ? 0.3 : -0.3));
    const e = estimateHz(xs);
    expect(Math.abs(e.hz - 60) / 60).toBeLessThan(0.005);
    expect(e.missed).toBe(0);
  });
  it('120 Hz and 119.88 Hz are distinguished', () => {
    expect(estimateHz(Array(500).fill(1000 / 120)).hz).toBeCloseTo(120, 6);
    expect(estimateHz(Array(500).fill(1000 / 119.88)).hz).toBeCloseTo(119.88, 6);
  });
  it('counts dropped frames', () => {
    const p = 1000 / 60;
    const xs = Array(100).fill(p);
    xs[10] = 2 * p;     // one skipped vsync
    xs[50] = 3 * p;     // two skipped
    const e = estimateHz(xs);
    expect(e.missed).toBe(3);
    expect(e.missedEvents.map((m) => m.frame)).toEqual([10, 50]);
    expect(Math.abs(e.hz - 60)).toBeLessThan(0.01);
  });
  it('too few samples', () => {
    expect(estimateHz([16.7]).hz).toBe(0);
  });
  it('rolling window', () => {
    const w = new IntervalWindow(10);
    for (let i = 0; i < 20; i++) w.push(1000 / 90, i);
    expect(w.length).toBe(10);
    expect(w.estimate().hz).toBeCloseTo(90, 6);
  });
});
