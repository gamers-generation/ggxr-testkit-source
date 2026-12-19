// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { mergePads, mergeSnapshots, registerPadSource, extraPads, extraPadCount, sameDevice, type PadLike } from './padsources';

const pad = (id: string): NonNullable<PadLike> => ({ id, mapping: 'standard', buttons: [], axes: [] });

describe('sameDevice', () => {
  it('matches the same vendor and product regardless of the name format', () => {
    expect(sameDevice('Xbox Wireless Controller (Vendor: 045e Product: 0b13)', 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)')).toBe(true);
    expect(sameDevice('Pad A (Vendor: 045e Product: 0b13)', 'Pad B (STANDARD GAMEPAD Vendor: 045e Product: 0b14)')).toBe(false);
  });
  it('falls back to the name: one contains the other once the brackets are stripped', () => {
    expect(sameDevice('Odin Controller', 'Odin Controller (STANDARD GAMEPAD)')).toBe(true);
    expect(sameDevice('DualSense Wireless Controller', 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)')).toBe(true);
    expect(sameDevice('Odin Controller', 'Xbox Wireless Controller')).toBe(false);
    expect(sameDevice('', 'x')).toBe(false);
    expect(sameDevice('abc', 'abc')).toBe(false); // too short to trust
  });
});

describe('mergePads', () => {
  it('a pad seen natively and by the browser is used once, the native one first', () => {
    const n = pad('Xbox Wireless Controller (Vendor: 045e Product: 0b13)');
    const w = pad('Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)');
    expect(mergePads([n], [w])).toEqual([n]);
  });
  it('different devices both stay; a browser-only pad is kept', () => {
    const n = pad('Odin Controller');
    const w = pad('Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)');
    expect(mergePads([n], [w, null])).toEqual([n, w]);
    expect(mergePads([], [w])).toEqual([w]);
  });
  it('matches one to one: two identical pads are still two', () => {
    const id = 'Xbox Wireless Controller (Vendor: 045e Product: 0b13)';
    expect(mergePads([pad(id), pad(id)], [pad(id), pad(id), pad(id)]).length).toBe(3);
    expect(mergePads([pad(id)], [pad(id), pad(id)]).length).toBe(2);
  });
});

describe('mergeSnapshots', () => {
  it('ORs buttons and takes the largest axis', () => {
    const m = mergeSnapshots([{ buttons: [true, false, false], axes: [0.2, -0.9] }, { buttons: [false, false, true, true], axes: [-0.5, 0.3, 0.1] }])!;
    expect(m.buttons).toEqual([true, false, true, true]);
    expect(m.axes).toEqual([-0.5, -0.9, 0.1]);
    expect(mergeSnapshots([])).toBeNull();
    const one = { buttons: [true], axes: [1] };
    expect(mergeSnapshots([one])).toBe(one);
  });
});

describe('registry', () => {
  it('registered sources feed extraPads and can be removed', () => {
    const src = { pads: () => [pad('Thing Controller')], padCount: () => 1, onChange: () => () => undefined };
    const before = extraPadCount();
    const off = registerPadSource(src);
    expect(extraPads().map((p) => p?.id)).toContain('Thing Controller');
    expect(extraPadCount()).toBe(before + 1);
    off();
    expect(extraPads().map((p) => p?.id)).not.toContain('Thing Controller');
    expect(extraPadCount()).toBe(before);
  });
});
