// SPDX-License-Identifier: GPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BatterySampler, SAMPLE_MS, toSample, type NativeBattery } from './power';
import { LocalScorecard, POWER_KEY, POWER_ON_KEY, STORE_KEY, powerEnabled } from './scores';

class Mem { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } }
const raw = (o: Partial<NativeBattery> = {}): Partial<NativeBattery> => ({ present: true, status: 3, plugged: 0, currentNow: -850_000, voltage: 3900, brightness: 50, autoBrightness: false, ...o });
const target = () => ({ label: 'This device', pixels: { width: 2400, height: 1080 }, name: 'Phone' });
const meter = { id: 'm', at: '2026-12-18T10:00:00.000Z', kind: 'power' as const, data: { source: 'meter', watts: 2.1 } };

afterEach(() => { vi.useRealTimers(); });

describe('battery readings from the plugin', () => {
  it('converts a reading', () => {
    expect(toSample(raw({ autoBrightness: true }), 7)).toMatchObject({ t: 7, brightness: 50, autoBrightness: true, battery: { state: 'ok', unit: 'uA' } });
  });
  it('a missing field is never a number', () => {
    expect(toSample({}, 0).battery.state).toBe('no-battery');
    expect(toSample(raw({ plugged: undefined }), 0).battery.state).toBe('ac');
    expect(toSample(raw({ currentNow: undefined }), 0).battery.state).toBe('not-reported');
    expect(toSample(raw({ brightness: null }), 0).brightness).toBeNull();
  });
  it('reads only between start and stop', async () => {
    vi.useFakeTimers();
    let reads = 0; let got = 0;
    const s = new BatterySampler(async () => { reads++; return raw(); }, () => 0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(reads).toBe(0);
    s.start(() => { got++; }, () => undefined);
    await vi.advanceTimersByTimeAsync(SAMPLE_MS * 3);
    expect(got).toBe(4);
    s.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(reads).toBe(4);
  });
  it('a failing plugin ends the run', async () => {
    vi.useFakeTimers();
    let ended = 0;
    new BatterySampler(async () => { throw new Error('x'); }).start(() => undefined, () => { ended++; });
    await vi.advanceTimersByTimeAsync(3000);
    expect(ended).toBe(1);
  });
});

describe('toggle and storage', () => {
  it('is off until it is turned on', () => {
    const kv = new Mem();
    expect(powerEnabled(kv)).toBe(false);
    kv.setItem(POWER_ON_KEY, 'on');
    expect(powerEnabled(kv)).toBe(true);
  });
  it('keeps power out of the scorecard, its exports and an old file while it is off', () => {
    const kv = new Mem();
    kv.setItem(STORE_KEY, JSON.stringify({ version: 1, devices: [{ deviceKey: 'a', deviceName: 'a', entries: [meter, { id: 't', at: meter.at, kind: 'timing', data: { hz: 60 } }] }] }));
    let on = false;
    const s = new LocalScorecard(kv, target, () => on);
    expect(s.all()[0].entries.map((e) => e.kind)).toEqual(['timing']);
    for (const text of [s.toJson(), s.toCsv('devices'), s.toCsv('entries')]) expect(text).not.toMatch(/power|meter/i);
    s.push('score:timing', { hz: 119.9 }, 'some-test');
    expect(kv.getItem(STORE_KEY)).not.toContain('"power"');
    on = true;
    s.reload();
    expect(s.all()[0].entries.map((e) => e.kind)).toContain('power');
    s.fileTo(target(), { ...meter, id: 'm2' });
    expect(kv.getItem(POWER_KEY)).toContain('m2');
    expect(kv.getItem(STORE_KEY)).not.toContain('m2');
    expect(s.toCsv('devices')).toContain('measured with a meter');
  });
});
