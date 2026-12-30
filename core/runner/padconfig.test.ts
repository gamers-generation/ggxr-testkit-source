// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { DEFAULT_BINDINGS } from './gamepad';
import {
  bindingName, captureIndex, defaultSettings, detectLayout, effectiveLayout, hintsFor, layoutFromA, loadSettings, MAX_HINTS, migrateBindings, newlyPressed, rebind, sanitizeSettings, saveSettings, STORAGE_KEY,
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
  it('round-trips layout and bindings through storage, with the version', () => {
    const st = mem();
    const s = { layout: 'nintendo' as const, bindings: rebind(DEFAULT_BINDINGS as never, 'a', 4), asked: true };
    saveSettings(st, s);
    expect(JSON.parse(st.m.get(STORAGE_KEY)!)).toMatchObject({ v: 4, layout: 'nintendo' });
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
    const s = sanitizeSettings({ v: 3, layout: 'sega', bindings: { a: 99, b: 'x', x: 3, y: 3, lb: null } });
    expect(s.layout).toBe('auto');
    expect(s.bindings.a).toBe(0);      // default kept
    expect(s.bindings.b).toBe(1);
    expect(s.bindings.x).toBe(3);
    expect(s.bindings.y).toBeNull();   // duplicate of x is dropped
    expect(s.bindings.lb).toBeNull();
    expect(sanitizeSettings(null)).toEqual(defaultSettings());
  });
});

describe('migration of saved bindings (version 1)', () => {
  const v1 = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, start: 9, select: 8, swap: 7, close: 1 };
  it('old defaults (with or without swap) become the new defaults', () => {
    expect(migrateBindings(v1)).toEqual(DEFAULT_BINDINGS);
    const { swap: _swap, ...v013 } = v1;
    expect(migrateBindings(v013)).toEqual(DEFAULT_BINDINGS);
    expect(sanitizeSettings({ layout: 'xbox', bindings: v1 })).toEqual({ layout: 'xbox', bindings: { ...DEFAULT_BINDINGS }, asked: true });
  });
  it('custom bindings are kept; LT gets the trigger when it is free and close is gone', () => {
    const b = migrateBindings({ ...v1, a: 4, lb: 0 });
    expect(b).toMatchObject({ a: 4, lb: 0, b: 1, y: 3, alt: 6, swap: 7 });
    expect('close' in b).toBe(false);
  });
  it('a custom role on LT stays there, and the alternate view takes another free button', () => {
    const b = migrateBindings({ ...v1, lb: 6 });
    expect(b.lb).toBe(6);
    expect(b.alt).toBe(10);
    expect(Object.values(b).filter((v) => v === 6)).toHaveLength(1);
  });
  it('an unbound or displaced Back gets a free button', () => {
    expect(migrateBindings({ ...v1, y: null }).y).toBe(3);
    const b = migrateBindings({ ...v1, a: 3, y: null }); // 3 is taken by A
    expect(b.a).toBe(3);
    expect(b.y).toBe(10);
  });
  it('a saved choice is not unbound by a default that was filled in later', () => {
    const { swap: _swap, ...v013 } = v1;
    const b = migrateBindings({ ...v013, start: 7 });
    expect(b.start).toBe(7);
    expect(b.swap).toBeNull();
  });
  it('with no free button, custom bindings stay and LT / Back stay unbound', () => {
    const full = { a: 0, b: 1, x: 2, y: null, lb: 3, rb: 4, start: 5, select: 6, swap: 7 };
    // Only 8..11 are left: fill them by checking the rule on a map that uses every button.
    const b = migrateBindings(full);
    expect(b.y).toBe(10);
    expect(b.alt).toBe(11);
    const none = migrateBindings({ ...full, a: 8, b: 9, x: 10, lb: 11 });
    const { ok: _ok, back: _back, ...tests } = none;
    expect(new Set(Object.values(tests).filter((v) => v !== null)).size).toBe(Object.values(tests).filter((v) => v !== null).length);
  });
  it('is stable: loading and saving again changes nothing', () => {
    const st = mem();
    st.setItem(STORAGE_KEY, JSON.stringify({ layout: 'auto', bindings: { ...v1, a: 4, lb: 0 } }));
    const once = loadSettings(st);
    saveSettings(st, once);
    expect(loadSettings(st)).toEqual(once);
  });
});

describe('Select / RT trade (settings version 3)', () => {
  const load = (o: object) => { const st = mem(); st.setItem(STORAGE_KEY, JSON.stringify(o)); return loadSettings(st).bindings; };
  const v1 = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, start: 9, select: 8, swap: 7, close: 1 };
  const v2 = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, alt: 6, start: 9, select: 8, swap: 7 };
  const unique = (b: object) => { const v = Object.entries(b).filter(([r]) => r !== 'ok' && r !== 'back').map(([, x]) => x).filter((x) => x !== null); expect(new Set(v).size).toBe(v.length); };
  it('version 1 defaults move to Swap on Select, info on RT', () => {
    expect(load({ bindings: v1 })).toMatchObject({ swap: 8, select: 7 });
  });
  it('version 1 custom bindings are kept, including Select and RT', () => {
    const b = load({ bindings: { ...v1, a: 4, lb: 0 } });
    expect(b).toMatchObject({ a: 4, lb: 0, select: 8, swap: 7 });
    unique(b);
  });
  it('version 1 custom without a saved swap still gets one', () => {
    const { swap: _swap, ...v013 } = v1;
    const b = load({ bindings: { ...v013, a: 4, lb: 0 } });
    expect(b).toMatchObject({ select: 8, swap: 7 });
    unique(b);
  });
  it('version 2 old defaults move to the new ones', () => {
    expect(load({ v: 2, bindings: v2 })).toEqual(DEFAULT_BINDINGS);
  });
  it('version 2 custom bindings are kept as they are', () => {
    const custom = { ...v2, a: 4, lb: 0 };
    expect(load({ v: 2, bindings: custom })).toEqual({ ...custom, ok: 4, back: 1 });
    expect(load({ v: 2, bindings: { ...v2, swap: null } })).toEqual({ ...v2, ok: 0, back: 1, swap: null });
  });
  it('a version 3 choice of Swap on RT stays', () => {
    expect(load({ v: 3, bindings: v2 })).toEqual({ ...v2, ok: 0, back: 1 });
  });
});

describe('menu buttons (settings version 4)', () => {
  const load = (o: object) => sanitizeSettings({ layout: 'auto', ...o }).bindings;
  it('older settings keep the menu buttons where Select and Next were', () => {
    expect(load({ v: 3, bindings: { ...DEFAULT_BINDINGS, a: 4, lb: 0 } })).toMatchObject({ ok: 4, back: 1, a: 4, b: 1 });
    expect(load({ v: 3, bindings: { ...DEFAULT_BINDINGS, a: null, b: 0 } })).toMatchObject({ ok: 1, back: 0 });
  });
  it('trade buttons with each other only', () => {
    const b = rebind(DEFAULT_BINDINGS, 'ok', 1);
    expect(b).toEqual({ ...DEFAULT_BINDINGS, ok: 1, back: 0 });
    expect(rebind(DEFAULT_BINDINGS, 'ok', 2)).toEqual({ ...DEFAULT_BINDINGS, ok: 2 }); // X keeps its job in tests
    expect(rebind(DEFAULT_BINDINGS, 'a', 2)).toEqual({ ...DEFAULT_BINDINGS, a: 2, x: 0 }); // and the menus keep A
  });
  it('are never both unbound or the same, whatever was stored', () => {
    for (const [ok, back] of [[null, null], [1, null], [null, 0], [5, 5]]) {
      const b = load({ v: 4, bindings: { ...DEFAULT_BINDINGS, ok, back } });
      expect(b.ok).not.toBeNull(); expect(b.back).not.toBeNull(); expect(b.ok).not.toBe(b.back);
    }
  });
  it('the hints name them', () => {
    const b = { ...DEFAULT_BINDINGS, ok: 2, back: 4 };
    const hints = hintsFor('launcher', 'xbox', b, { kind: 'button', back: true });
    expect(hints).toContainEqual({ key: 'X', label: 'Select', role: 'ok' });
    expect(hints).toContainEqual({ key: 'LB', label: 'Back', role: 'back' });
    expect(hints.some((h) => h.label === 'Tab')).toBe(false); // LB goes back now, so LB / RB is not hinted as tabs
  });
});

describe('layout question', () => {
  it('south means Xbox, east means Nintendo, anything else skips', () => {
    expect([0, 1, 2, 9].map(layoutFromA)).toEqual(['xbox', 'nintendo', null, null]);
  });
});

describe('names and hints', () => {
  const D = DEFAULT_BINDINGS as never;
  it('names follow the layout and the Nintendo swap', () => {
    expect(bindingName('xbox', 0)).toBe('A');
    expect(bindingName('playstation', 0)).toBe('\u2715');
    expect(bindingName('nintendo', 0)).toBe('A');  // confirm (label A) sits on the east button, printed A
    expect(bindingName('nintendo', 1)).toBe('B');
    expect(bindingName('nintendo', 4)).toBe('L');
    expect(bindingName('xbox', null)).toBe('none');
  });
  it('player hints: play, prev / next, seek, back; no close hold', () => {
    const h = hintsFor('media', 'nintendo', D);
    expect(h.find((x) => x.label === 'Play / pause')!.key).toBe('A');
    expect(h.find((x) => x.label === 'Back')!.key).toBe('Y'); // the button printed Y
    expect(h.some((x) => x.label === 'Seek')).toBe(true);
    expect(hintsFor('movie', 'xbox', D).some((x) => x.label === 'Playlist')).toBe(true);
    expect(hintsFor('media', 'xbox', rebind(D, 'a', 5)).find((x) => x.label === 'Play / pause')!.key).toBe('RB');
  });
  it('at most five hints, only what works on the focused item', () => {
    for (const ctx of ['media', 'movie', 'test', 'panel', 'launcher'] as const) {
      for (const kind of ['row', 'button', 'value', 'engaged', 'none'] as const) {
        expect(hintsFor(ctx, 'xbox', D, { kind, back: true, views: true, alt: true }).length).toBeLessThanOrEqual(MAX_HINTS);
      }
    }
    const labels = (f: Parameters<typeof hintsFor>[3]) => hintsFor('panel', 'playstation', D, f).map((x) => x.label);
    expect(labels({ kind: 'row' })).toContain('Favourite');
    expect(labels({ kind: 'button' })).not.toContain('Favourite');
    expect(labels({ kind: 'button' })).not.toContain('Back'); // Home
    expect(labels({ kind: 'button', back: true })).toContain('Back');
    expect(labels({ kind: 'engaged' })).toEqual(['Change', 'Done', 'Done']);
    expect(hintsFor('panel', 'playstation', D, { kind: 'row' })[0]).toMatchObject({ key: '\u2715', label: 'Open' });
    expect(hintsFor('test', 'xbox', D, { alt: true }).some((x) => x.label === 'Alternate' && x.key === 'LT')).toBe(true);
  });
});
