// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { CalibrationStore, clampCal, displayKey, IDENTITY, isIdentity, lut, matchMode, tableValues, TestModeStore, validLut } from './calibration';
import type { NativeDisplay } from './display-modes';
import { parseToOutput } from './output-protocol';

class MemKV { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } }

const disp = (over: Partial<NativeDisplay> = {}): NativeDisplay => ({
  displayId: 2, name: 'VITURE', isActivityDisplay: false, isDefault: false, isPresentation: true, flags: 8, state: 'on',
  current: { modeId: 1, width: 1920, height: 1080, refreshRate: 60 }, modes: [], hdrTypes: [], wideColorGamut: false, ...over,
});

describe('calibration LUT', () => {
  it('identity is a straight line from 0 to 1', () => {
    const t = lut(IDENTITY, 5);
    expect(t.r).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(t.g).toEqual(t.r);
    expect(isIdentity(IDENTITY)).toBe(true);
  });
  it('gamma bends mid-tones only; brightness and gains scale; black stays black', () => {
    const t = lut({ gamma: 2, brightness: 0.8, red: 1, green: 0.9, blue: 0.5 }, 3);
    expect(t.r).toEqual([0, 0.2, 0.8]); // 0.8 × 0.5²
    expect(t.g).toEqual([0, 0.18, 0.72]);
    expect(t.b).toEqual([0, 0.1, 0.4]);
    const lift = lut({ ...IDENTITY, gamma: 0.5 }, 3);
    expect(lift.r[1]).toBeCloseTo(Math.SQRT1_2, 4);
  });
  it('clamps out-of-range and junk values', () => {
    expect(clampCal({ gamma: 9, brightness: -1, red: 2, green: Number.NaN, blue: 'x' })).toEqual({ gamma: 2, brightness: 0.2, red: 1, green: 1, blue: 1 });
    const t = lut({ gamma: 1, brightness: 1, red: 1, green: 1, blue: 1 });
    expect(t.r).toHaveLength(33);
    expect(Math.max(...t.r)).toBe(1);
  });
  it('table values and LUT validation for the output protocol', () => {
    expect(tableValues(lut(IDENTITY, 3)).R).toBe('0 0.5 1');
    expect(validLut({ r: [0, 1], g: [0, 1], b: [0, 1] })).not.toBeNull();
    expect(validLut({ r: [0, 2], g: [0, 1], b: [0, 1] })).toBeNull();
    expect(validLut({ r: [0], g: [0, 1], b: [0, 1] })).toBeNull();
    expect(validLut({ r: ['0', 1], g: [0, 1], b: [0, 1] })).toBeNull();
    expect(parseToOutput(JSON.stringify({ t: 'cal', lut: null }))).toEqual({ t: 'cal', lut: null });
    expect(parseToOutput(JSON.stringify({ t: 'cal', lut: lut(IDENTITY, 3) }))).toEqual({ t: 'cal', lut: lut(IDENTITY, 3) });
    expect(parseToOutput(JSON.stringify({ t: 'cal', lut: { r: 'x' } }))).toBeNull();
  });
});

describe('per-display stores', () => {
  it('display key prefers the EDID product, then built-in, then the name', () => {
    expect(displayKey(disp({ product: { manufacturerPnpId: 'VIT', productId: '1234', name: 'Beast', connection: 'direct' } }))).toBe('edid:VIT:1234:Beast');
    expect(displayKey(disp({ isDefault: true, displayId: 0 }))).toBe('builtin');
    expect(displayKey(disp())).toBe('name:VITURE');
  });
  it('calibration store saves per display, drops identity, skips HDR tests by default', () => {
    const kv = new MemKV();
    const s = new CalibrationStore(kv);
    s.set('a', { ...IDENTITY, gamma: 1.2 });
    s.set('b', IDENTITY);
    const s2 = new CalibrationStore(kv);
    expect(s2.get('a').gamma).toBe(1.2);
    expect(s2.get('b')).toEqual(IDENTITY);
    expect(s2.lutFor('a', false)).not.toBeNull();
    expect(s2.lutFor('a', true)).toBeNull();
    s2.skipHdr = false;
    expect(new CalibrationStore(kv).lutFor('a', true)).not.toBeNull();
    expect(s2.lutFor('b', false)).toBeNull();
  });
  it('test mode matches by size and rate, not mode id', () => {
    const modes = [{ modeId: 7, width: 1920, height: 1080, refreshRate: 60.000004 }, { modeId: 8, width: 1920, height: 1080, refreshRate: 120 }];
    expect(matchMode(modes, { width: 1920, height: 1080, refreshRate: 60 })?.modeId).toBe(7);
    expect(matchMode(modes, { width: 1280, height: 720, refreshRate: 60 })).toBeNull();
    const kv = new MemKV();
    new TestModeStore(kv).set('k', { width: 1920, height: 1080, refreshRate: 120 });
    expect(new TestModeStore(kv).get('k')).toEqual({ width: 1920, height: 1080, refreshRate: 120 });
  });
});
