// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { androidBattery, androidVolts, parseNvidiaLine, windowsBattery, type AndroidBattery, type BatteryReading, type WindowsBattery } from './readings';
import { BATTERY_MARGIN, difference, summarise, type Sample } from './stats';
import { isPowerData, powerValue, type PowerData } from './data';
import { ADDED_TIMING, PowerRun, RUN_TEXT, WARN_TEXT, type PowerSample, type RunDisplay } from './run';

const win = (o: Partial<WindowsBattery> = {}): WindowsBattery => ({ present: true, acOnline: false, charging: false, discharging: true, maxCapacity: 50_000, rate: -9400, relative: false, ...o });
const andr = (o: Partial<AndroidBattery> = {}): AndroidBattery => ({ present: true, status: 3, plugged: 0, currentNow: -850_000, voltage: 3900, ...o });

describe('Windows battery', () => {
  it('turns a discharge rate into watts', () => {
    expect(windowsBattery(win())).toEqual({ state: 'ok', watts: 9.4, key: '-9400' });
    expect(windowsBattery(win({ rate: 0x100000000 - 9400 })).watts).toBeCloseTo(9.4); // the same DWORD, unsigned
  });
  it('says charging or mains instead of a number', () => {
    expect(windowsBattery(win({ charging: true, acOnline: true, rate: 20_000 })).state).toBe('charging');
    expect(windowsBattery(win({ acOnline: true })).state).toBe('ac');
  });
  it('refuses everything that is not a real discharge rate in mW', () => {
    expect(windowsBattery(win({ present: false })).state).toBe('no-battery');
    for (const rate of [0x80000000, -0x80000000, 0, 9400]) expect(windowsBattery(win({ rate })).state).toBe('not-reported');
    expect(windowsBattery(win({ relative: true })).state).toBe('relative');
    expect(windowsBattery(win({ maxCapacity: 100, rate: -12 })).state).toBe('relative');
    expect(windowsBattery(win({ rate: -900_000 })).state).toBe('implausible');
    for (const x of [win({ present: false }), win({ rate: 0 }), win({ relative: true })]) expect(windowsBattery(x).watts).toBeUndefined();
  });
});

describe('Android battery', () => {
  it('reads µA and mA of either sign as the same power', () => {
    for (const c of [-850_000, 850_000, -850, 850]) expect(androidBattery(andr({ currentNow: c })).watts).toBeCloseTo(3.315);
    expect(androidBattery(andr({ currentNow: 850 })).unit).toBe('mA');
    expect(androidBattery(andr({ currentNow: 850_000 })).unit).toBe('uA');
  });
  it('uses the charging state, not the sign', () => {
    expect(androidBattery(andr({ status: 2, plugged: 1, currentNow: -850_000 })).state).toBe('charging');
    expect(androidBattery(andr({ status: 5, plugged: 2 })).state).toBe('ac');
    expect(androidBattery(andr({ status: 3, plugged: 1 })).state).toBe('ac'); // plugged in but draining
    expect(androidBattery(andr({ status: 1 })).state).toBe('not-reported');
  });
  it('refuses missing, sentinel and ambiguous values', () => {
    for (const c of [null, 0, -0x80000000, Number.NaN]) expect(androidBattery(andr({ currentNow: c })).state).toBe('not-reported');
    expect(androidBattery(andr({ currentNow: 20_000 })).state).toBe('implausible'); // 0.08 W or 78 W
    expect(androidBattery(andr({ currentNow: 40_000_000 })).state).toBe('implausible');
    expect(androidBattery(andr({ voltage: null })).state).toBe('implausible');
    expect(androidBattery(andr({ present: false })).state).toBe('no-battery');
  });
  it('normalises mV, µV and V', () => {
    expect(androidVolts(3900)).toBe(3.9);
    expect(androidVolts(3_900_000)).toBe(3.9);
    expect(androidVolts(4)).toBe(4);
    expect(androidVolts(100)).toBeNull();
  });
});

describe('nvidia-smi line', () => {
  it('reads watts, and a missing sensor as null', () => {
    expect(parseNvidiaLine('0, NVIDIA GeForce RTX 5070 Ti, 19.91')).toEqual({ index: 0, name: 'NVIDIA GeForce RTX 5070 Ti', watts: 19.91 });
    for (const v of ['[N/A]', '[Not Supported]', '0.00', '[Unknown Error]']) expect(parseNvidiaLine(`1, GPU, ${v}`)?.watts).toBeNull();
    expect(parseNvidiaLine('NVIDIA-SMI has failed')).toBeNull();
  });
});

const series = (vals: number[], each = 1): Sample[] => vals.flatMap((w, i) => Array.from({ length: each }, (_, k) => ({ t: (i * each + k) * 1000, w, key: String(w) })));

describe('average and spread', () => {
  it('averages over every reading', () => {
    const s = summarise(series([8, 10, 8, 10, 8, 10]), BATTERY_MARGIN)!;
    expect(s.mean).toBeCloseTo(9);
    expect(s.updates).toBe(6);
    expect(s.plusMinus).toBeCloseTo(1.15, 1); // sample sd 1.095, t(5) 2.57
  });
  it('repeated readings do not shrink the spread', () => {
    const once = summarise(series([8, 10, 8, 10, 8, 10]), BATTERY_MARGIN)!;
    const held = summarise(series([8, 10, 8, 10, 8, 10], 20), BATTERY_MARGIN)!;
    expect(held.updates).toBe(6);
    expect(held.mean).toBeCloseTo(once.mean);
    expect(held.plusMinus).toBeCloseTo(once.plusMinus);
  });
  it('a steady gauge still has the sensor margin, a drift counts as uncertainty', () => {
    expect(summarise(series([5, 5, 5, 5]), BATTERY_MARGIN)).toMatchObject({ updates: 1, plusMinus: 0.1 });
    expect(summarise(series([50, 50]), BATTERY_MARGIN)!.plusMinus).toBeCloseTo(0.5);
    expect(summarise(series(Array.from({ length: 60 }, (_, i) => 8 + i * 0.1)), BATTERY_MARGIN)!.plusMinus).toBeCloseTo(1.5);
    expect(summarise([], BATTERY_MARGIN)).toBeNull();
  });
  it('classifies the difference', () => {
    const a = { mean: 9, plusMinus: 0.3 };
    const d = difference(a, { mean: 11, plusMinus: 0.4 });
    expect(d).toMatchObject({ outcome: 'value', watts: 2 });
    expect(d.plusMinus).toBeCloseTo(0.5);
    expect(difference(a, { mean: 9.4, plusMinus: 0.4 }).outcome).toBe('too-small');
    expect(difference(a, { mean: 8.7, plusMinus: 0.4 }).outcome).toBe('too-small');
    expect(difference(a, { mean: 8, plusMinus: 0.4 }).outcome).toBe('negative');
  });
});

// ---- state machine ----
const host: RunDisplay = { id: '1', name: 'Laptop', mode: '1920x1080@60' };
const glasses: RunDisplay = { id: '2', name: 'Glasses', mode: '1920x1080@120' };
const ok = (w: number): BatteryReading => ({ state: 'ok', watts: w, key: String(w) });
interface Feed { base: number; displays?: RunDisplay[]; from?: number; until?: number; hold?: number; over?: (sec: number) => Partial<PowerSample> }
/** Feeds one sample every 2 s; the gauge changes every `hold` s and wobbles by 0.1 W. Returns the last time. */
function feed(r: PowerRun, f: Feed): number {
  const from = f.from ?? 0;
  let t = from;
  for (let s = 0; s <= (f.until ?? 400) && r.active; s += 2) {
    t = from + s * 1000;
    const n = Math.floor(s / (f.hold ?? 6));
    r.tick({ t, battery: ok(f.base + (n % 2 ? 0.1 : -0.1) + n * 1e-6), brightness: 60, ...f.over?.(s) }, f.displays ?? [host]);
  }
  return t;
}
const added = (): PowerRun => new PowerRun('added-draw', 'windows', 'grey', [host]);
const both2 = [host, glasses];

describe('guided measurement', () => {
  it('settles, averages, waits for the glasses, then gives the difference', () => {
    const r = added();
    r.tick({ t: 0, battery: ok(30), brightness: 60 }, [host]);
    expect(r.phase).toBe('settle');
    expect(r.secondsLeft()).toBe(ADDED_TIMING.settleSec + ADDED_TIMING.measureSec);
    // a high draw while settling must not reach the average
    const t = feed(r, { base: 9, from: 2000, over: (s) => (s < 40 ? { battery: ok(30) } : {}) });
    expect(r.phase).toBe('swap');
    expect(r.result).toBeNull();
    expect(r.beginSecond(both2)).toBe(true);
    feed(r, { base: 12, from: t + 600_000, displays: both2 }); // a long wait between the steps is fine
    expect(r.phase).toBe('done');
    expect(r.glasses).toEqual(glasses);
    expect(r.result).toMatchObject({ source: 'added-draw', outcome: 'value', pattern: 'grey', warnings: [] });
    const d = r.result as Extract<PowerData, { source: 'added-draw' }>;
    expect(d.watts).toBeCloseTo(3, 1);
    expect(d.without.watts).toBeCloseTo(9, 1);
    expect(d.without.updates).toBeLessThan(20); // 46 samples, one update every 6 s
    expect(isPowerData(d)).toBe(true);
  });
  const both = (b: number): PowerRun => { const r = added(); const t = feed(r, { base: 9 }); r.beginSecond(both2); feed(r, { base: b, from: t + 5000, displays: both2 }); return r; };
  it('noise is too small to measure, with no number', () => {
    const r = both(9.02);
    expect(r.result).toMatchObject({ outcome: 'too-small' });
    expect(r.result).not.toHaveProperty('watts');
    expect(powerValue(r.result!)).toBe('too small to measure');
  });
  it('clearly negative means repeat, and nothing can be saved', () => {
    const r = both(7);
    expect(r.phase).toBe('failed');
    expect(r.message).toBe(RUN_TEXT.negative);
    expect(r.result).toBeNull();
  });
  it('stops when the charger goes in, in either step', () => {
    for (const state of ['charging', 'ac'] as const) {
      const r = added();
      feed(r, { base: 9, over: (s) => (s >= 100 ? { battery: { state } } : {}) });
      expect(r.phase).toBe('failed');
      expect(r.message).toBe(RUN_TEXT.plugged);
    }
    const r = added();
    const t = feed(r, { base: 9 });
    r.beginSecond(both2);
    feed(r, { base: 12, from: t + 5000, displays: both2, over: () => ({ battery: { state: 'ac' } }) });
    expect(r.message).toBe(RUN_TEXT.plugged);
  });
  it('starting on mains says so', () => {
    const r = added();
    feed(r, { base: 9, over: () => ({ battery: { state: 'ac' } }) });
    expect(r.message).toMatch(/On mains power/);
  });
  it('stops when a display comes or goes mid-step', () => {
    const r = added();
    feed(r, { base: 9, until: 60 });
    r.tick({ t: 62_000, battery: ok(9), brightness: 60 }, both2);
    expect(r.message).toBe(RUN_TEXT.displays);
    const q = added();
    const t = feed(q, { base: 9 });
    q.beginSecond(both2);
    const u = feed(q, { base: 12, from: t + 5000, until: 60, displays: both2 });
    q.tick({ t: u + 2000, battery: ok(12), brightness: 60 }, [host]);
    expect(q.message).toBe(RUN_TEXT.displays);
  });
  it('step 2 needs exactly one new display', () => {
    const r = added();
    feed(r, { base: 9 });
    expect(r.secondStepProblem([host])).toBe(RUN_TEXT.noNew);
    expect(r.secondStepProblem([glasses])).toBe(RUN_TEXT.missing);
    expect(r.secondStepProblem([host, glasses, { ...glasses, id: '3' }])).toBe(RUN_TEXT.several);
    expect(r.beginSecond([host])).toBe(false);
    expect(r.phase).toBe('swap');
  });
  it('stops on a brightness change, also between the steps', () => {
    const r = added();
    feed(r, { base: 9, over: (s) => ({ brightness: s > 80 ? 80 : 60 }) });
    expect(r.message).toBe(RUN_TEXT.brightness);
    const q = added();
    const t = feed(q, { base: 9 });
    q.beginSecond(both2);
    feed(q, { base: 12, from: t + 5000, displays: both2, over: () => ({ brightness: 40 }) });
    expect(q.message).toBe(RUN_TEXT.brightness);
  });
  it('warns about what it cannot check', () => {
    const r = added();
    const o = (): Partial<PowerSample> => ({ brightness: null, autoBrightness: true });
    const t = feed(r, { base: 9, over: o });
    const changed = [{ ...host, mode: '1280x720@60' }, glasses];
    r.beginSecond(changed);
    feed(r, { base: 12, from: t + 5000, displays: changed, over: o });
    expect((r.result as { warnings: string[] }).warnings.sort()).toEqual([WARN_TEXT.auto, WARN_TEXT.brightness, WARN_TEXT.mode].sort());
  });
  it('stops after sleep or a pause, and when the unit changes', () => {
    const r = added();
    feed(r, { base: 9, until: 60 });
    r.tick({ t: 300_000, battery: ok(9), brightness: 60 }, [host]);
    expect(r.message).toBe(RUN_TEXT.gap);
    const q = new PowerRun('battery', 'android', 'grey', [host]);
    feed(q, { base: 3, over: (s) => ({ battery: { ...ok(3 + s * 0.001), unit: s < 50 ? 'uA' : 'mA' } }) });
    expect(q.message).toBe(RUN_TEXT.units);
  });
  it('gives no number when the gauge hardly updates or mostly fails', () => {
    const stuck = added();
    feed(stuck, { base: 9, hold: 60 });
    expect(stuck.message).toMatch(/too few for a reliable number/);
    const broken = added();
    feed(broken, { base: 9, over: (s) => (s % 6 ? { battery: { state: 'not-reported' } } : {}) });
    expect(broken.message).toBe(RUN_TEXT.unreadable);
    const some = new PowerRun('battery', 'windows', 'grey', [host]);
    feed(some, { base: 9, over: (s) => (s % 10 === 0 ? { battery: { state: 'implausible' } } : {}) });
    expect(some.phase).toBe('done');
  });
  it('device power is one step; no battery ends it at once', () => {
    const r = new PowerRun('battery', 'windows', 'grey', [host]);
    feed(r, { base: 9 });
    expect(r.result).toMatchObject({ source: 'battery', platform: 'windows' });
    const n = new PowerRun('battery', 'windows', 'grey', [host]);
    feed(n, { base: 9, over: () => ({ battery: { state: 'no-battery' } }) });
    expect(n.message).toMatch(/no battery/);
  });
});
