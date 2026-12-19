// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { DEFAULT_BINDINGS } from './gamepad';
import {
  bindingName, captureIndex, defaultSettings, detectLayout, effectiveLayout, hintsFor, loadSettings, newlyPressed, rebind, sanitizeSettings, saveSettings, STORAGE_KEY,
} from './padconfig';

const mem = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };

describe('detectLayout', () => {
  it('recognises Nintendo pads by vendor id and name (Chrome and Firefox id formats)', () => {
    expect(detectLayout('Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)')).toBe('nintendo');
    expect(detectLayout('057e-2009-Pro Controller')).toBe('nintendo');
    expect(detectLayout('Joy-Con (L+R) (STANDARD GAMEPAD Vendor: 057e Product: 200e)')).toBe('nintendo');
    expect(detectLayout('Nintendo Switch Pro Controller')).toBe('nintendo');
  });
  it('recognises PlayStation pads', () => {
    expect(detectLayout('DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)')).toBe('playstation');
    expect(detectLayout('054c-09cc-Wireless Controller')).toBe('playstation');
    expect(detectLayout('PS4 Controller')).toBe('playstation');
  });
  it('Xbox, unknown and empty ids are Xbox (Android handhelds report generic names)', () => {
    expect(detectLayout('Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)')).toBe('xbox');
    expect(detectLayout('Xbox 360 Controller (XInput STANDARD GAMEPAD)')).toBe('xbox');
    expect(detectLayout('Odin Controller')).toBe('xbox');
    expect(detectLayout('')).toBe('xbox');
    expect(detectLayout(null)).toBe('xbox');
  });
  it('a manual override beats detection', () => {
    const s = { ...defaultSettings(), layout: 'xbox' as const };
    expect(effectiveLayout(s, 'Pro Controller 057e')).toBe('xbox');
    expect(effectiveLayout(defaultSettings(), 'Pro Controller 057e')).toBe('nintendo');
    expect(effectiveLayout({ ...s, layout: 'nintendo' }, 'Xbox')).toBe('nintendo');
  });
});

describe('rebind', () => {
  it('rebinding to a button another role uses swaps the two', () => {
    const b = rebind(DEFAULT_BINDINGS as never, 'a', 4);
    expect(b.a).toBe(4);
    expect(b.lb).toBe(0);
    expect(b.b).toBe(1);
  });
  it('close may share a button with a tap role and does not steal it', () => {
    const b = rebind(DEFAULT_BINDINGS as never, 'close', 2);
    expect(b.close).toBe(2);
    expect(b.x).toBe(2);
    const c = rebind(DEFAULT_BINDINGS as never, 'x', 1); // x onto B: b and close are not both pulled along
    expect(c.x).toBe(1);
    expect(c.b).toBe(2);
    expect(c.close).toBe(1);
  });
  it('does not mutate and can unbind', () => {
    const before = { ...DEFAULT_BINDINGS };
    const b = rebind(before, 'y', null);
    expect(b.y).toBeNull();
    expect(before.y).toBe(3);
  });
});

describe('captureIndex / newlyPressed', () => {
  it('stores the label-space index: the physical south button on Nintendo is label B (1)', () => {
    expect(captureIndex(0, false)).toBe(0);
    expect(captureIndex(0, true)).toBe(1);
    expect(captureIndex(3, true)).toBe(2);
    expect(captureIndex(8, true)).toBe(8);
  });
  it('rejects the D-pad, home and junk', () => {
    expect(captureIndex(12, false)).toBeNull();
    expect(captureIndex(16, false)).toBeNull();
    expect(captureIndex(-1, false)).toBeNull();
    expect(captureIndex(1.5, false)).toBeNull();
  });
  it('detects a new press only, never what was already down', () => {
    const none = Array(17).fill(false);
    const one = none.map((_, i) => i === 5);
    expect(newlyPressed(null, one)).toBeNull();
    expect(newlyPressed(one, one)).toBeNull();
    expect(newlyPressed(none, one)).toBe(5);
    expect(newlyPressed(none, none.map((_, i) => i === 14))).toBeNull(); // D-pad is not bindable
  });
});

describe('persistence', () => {
  it('round-trips layout and bindings through storage', () => {
    const st = mem();
    const s = { layout: 'nintendo' as const, bindings: rebind(DEFAULT_BINDINGS as never, 'a', 4) };
    saveSettings(st, s);
    expect(JSON.parse(st.m.get(STORAGE_KEY)!).layout).toBe('nintendo');
    expect(loadSettings(st)).toEqual(s);
  });
  it('missing, corrupt or hostile storage gives the defaults', () => {
    expect(loadSettings(mem())).toEqual(defaultSettings());
    const bad = mem(); bad.setItem(STORAGE_KEY, '{nope');
    expect(loadSettings(bad)).toEqual(defaultSettings());
    expect(loadSettings(null)).toEqual(defaultSettings());
    expect(() => saveSettings({ getItem: () => null, setItem: () => { throw new Error('quota'); } }, defaultSettings())).not.toThrow();
  });
  it('sanitizes: unknown layout, out-of-range and non-integer buttons, duplicates', () => {
    const s = sanitizeSettings({ layout: 'sega', bindings: { a: 99, b: 'x', x: 3, y: 3, lb: null, close: 7 } });
    expect(s.layout).toBe('auto');
    expect(s.bindings.a).toBe(0);      // default kept
    expect(s.bindings.b).toBe(1);
    expect(s.bindings.x).toBe(3);
    expect(s.bindings.y).toBeNull();   // duplicate of x is dropped
    expect(s.bindings.lb).toBeNull();
    expect(s.bindings.close).toBe(7);
    expect(sanitizeSettings(null)).toEqual(defaultSettings());
  });
});

describe('names and hints', () => {
  it('names follow the layout and the Nintendo swap', () => {
    expect(bindingName('xbox', 0)).toBe('A');
    expect(bindingName('playstation', 0)).toBe('\u2715');
    expect(bindingName('nintendo', 0)).toBe('A');  // confirm (label A) sits on the east button, printed A
    expect(bindingName('nintendo', 1)).toBe('B');
    expect(bindingName('nintendo', 4)).toBe('L');
    expect(bindingName('xbox', null)).toBe('none');
  });
  it('hints use the active bindings and show the close hold', () => {
    const h = hintsFor('media', 'nintendo', DEFAULT_BINDINGS as never);
    expect(h.find((x) => x.label === 'Play / pause')!.key).toBe('A');
    expect(h.find((x) => x.label === 'Close')!.key).toBe('Hold B');
    expect(h.some((x) => x.label === 'Scrub')).toBe(true);
    const remapped = hintsFor('media', 'xbox', rebind(DEFAULT_BINDINGS as never, 'a', 5));
    expect(remapped.find((x) => x.label === 'Play / pause')!.key).toBe('RB');
    expect(hintsFor('test', 'xbox', DEFAULT_BINDINGS as never).some((x) => x.label === 'HUD' && x.key === 'View')).toBe(true);
    expect(hintsFor('panel', 'playstation', DEFAULT_BINDINGS as never).some((x) => x.label === 'Open' && x.key === '\u2715')).toBe(true);
  });
});
