// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { seekAxis, SeekStepper, seekTarget } from './seek';
import { NO_ANALOG, type Analog } from './gamepad';

const stick = (over: Partial<Analog>): Analog => ({ ...NO_ANALOG, ...over });
/** Hold a stick for `ms` in 20 ms frames; returns [time, seconds] for every step. */
function hold(s: SeekStepper, a: Analog, ms: number): [number, number][] {
  const out: [number, number][] = [];
  for (let t = 0; t <= ms; t += 20) { const d = s.step(a, t === 0 ? 0 : 0.02); if (d !== 0) out.push([t, d]); }
  return out;
}

describe('seekAxis', () => {
  it('only the dominant axis counts; either stick; up is forward', () => {
    expect(seekAxis(stick({ lx: 0.8, ly: 0.6 }))).toEqual({ axis: 'h', v: 0.8 });
    expect(seekAxis(stick({ lx: 0.6, ly: -0.8 }))).toEqual({ axis: 'v', v: 0.8 });
    expect(seekAxis(stick({ lx: 0.3, rx: -1 }))).toEqual({ axis: 'h', v: -1 });
    expect(seekAxis(stick({ ry: 1 }))).toEqual({ axis: 'v', v: -1 });
  });
});

describe('SeekStepper', () => {
  it('a flick is one step: 1 s sideways, 10 s up or down', () => {
    for (const [a, sec] of [[stick({ lx: 1 }), 1], [stick({ lx: -1 }), -1], [stick({ ly: -1 }), 10], [stick({ ry: 1 }), -10]] as const) {
      const s = new SeekStepper();
      expect(s.step(a, 0)).toBe(sec);
      expect(s.step(a, 0.02)).toBe(0);
      expect(s.step(NO_ANALOG, 0.02)).toBe(0);
    }
  });
  it('holding repeats after a pause and speeds up', () => {
    const times = hold(new SeekStepper(), stick({ lx: 1 }), 4000).map(([t]) => t);
    expect(times[0]).toBe(0);
    expect(times[1]).toBeGreaterThanOrEqual(440);
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    expect(gaps.at(-1)!).toBeLessThan(gaps[1]);
  });
  it('flick, release, flick gives two steps; a wobble above the release point does not', () => {
    const s = new SeekStepper();
    expect(s.step(stick({ lx: 1 }), 0)).toBe(1);
    expect(s.step(stick({ lx: 0.4 }), 0.02)).toBe(0); // still held
    expect(s.step(stick({ lx: 0.7 }), 0.02)).toBe(0); // no second step
    expect(s.step(NO_ANALOG, 0.02)).toBe(0);
    expect(s.step(stick({ lx: 1 }), 0.02)).toBe(1);
  });
  it('a diagonal fires one axis only', () => {
    const s = new SeekStepper();
    expect(s.step(stick({ lx: 0.7, ly: 0.69 }), 0)).toBe(1);
    expect(hold(new SeekStepper(), stick({ lx: 0.6, ly: 0.75 }), 100)).toEqual([[0, -10]]);
  });
  it('small deflections do nothing', () => {
    expect(new SeekStepper().step(stick({ lx: 0.45, ry: 0.4 }), 0)).toBe(0);
  });
});

describe('seekTarget', () => {
  it('clamps at both ends, stopping just short of the end', () => {
    expect(seekTarget(0.4, -1, 30)).toBe(0);
    expect(seekTarget(5, -10, 30)).toBe(0);
    expect(seekTarget(25, 10, 30)).toBeCloseTo(29.9, 6);
    expect(seekTarget(29.95, 1, 30)).toBeCloseTo(29.95, 6); // never moves backwards on a forward seek
    expect(seekTarget(12, 1, 30)).toBe(13);
  });
  it('an unknown duration only clamps the start', () => {
    expect(seekTarget(100, 10, NaN)).toBe(110);
    expect(seekTarget(3, -10, Infinity)).toBe(0);
  });
});
