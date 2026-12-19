// SPDX-License-Identifier: GPL-3.0-only
// Native gamepad source (Android key / motion events forwarded by GamepadBridge.kt) and how it merges with the browser's pads.
import { describe, expect, it } from 'vitest';
import { NativePadSource, installNativePad } from './nativepad';
import { PadInput } from '../../core/runner/padinput';
import { registerPadSource } from '../../core/runner/padsources';

const btn = (...down: number[]): number[] => Array.from({ length: 17 }, (_, i) => (down.includes(i) ? 1 : 0));
const msg = (id: number, name: string, down: number[] = [], axes = [0, 0, 0, 0]) => ({ id, name, connected: true, buttons: btn(...down), axes });
const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };

describe('NativePadSource', () => {
  it('connects on the first message, updates silently, disconnects on connected:false', () => {
    const s = new NativePadSource();
    let changes = 0;
    s.onChange(() => { changes++; });
    expect(s.handle(msg(4, 'Odin Controller'))).toBe(true);
    expect(changes).toBe(1);
    expect(s.handle(msg(4, 'Odin Controller', [0]))).toBe(false); // an update, not a connect
    expect(changes).toBe(1);
    expect(s.count).toBe(1);
    const [p] = s.pads();
    expect(p).toMatchObject({ id: 'Odin Controller', mapping: 'standard' });
    expect(p!.buttons[0]).toEqual({ pressed: true });
    expect(p!.buttons[1]).toEqual({ pressed: false });
    expect(s.handle({ id: 4, connected: false })).toBe(true);
    expect(changes).toBe(2);
    expect(s.count).toBe(0);
    expect(s.handle({ id: 4, connected: false })).toBe(false);
  });
  it('drops malformed input, clamps axes, caps the device count and the name', () => {
    const s = new NativePadSource();
    for (const bad of [null, 'x', 5, [], {}, { id: -1, buttons: [], axes: [] }, { id: 1.5, buttons: [], axes: [] }, { id: 1, buttons: 'x', axes: [] }, { id: 1, buttons: [], axes: null }]) expect(s.handle(bad)).toBe(false);
    expect(s.count).toBe(0);
    s.handle({ id: 1, name: 'n'.repeat(500), connected: true, buttons: [1, true, 'yes'], axes: [5, -5, NaN, 'x'] });
    const [p] = s.pads();
    expect(p!.id!.length).toBe(120);
    expect(Array.from(p!.axes)).toEqual([1, -1, 0, 0]);
    expect(Array.from(p!.buttons).map((b) => b.pressed)).toEqual([true, true, false]);
    for (let i = 2; i < 20; i++) s.handle(msg(i, `Pad ${i}`));
    expect(s.count).toBe(8);
  });
});

describe('NativePadSource short taps', () => {
  it('a press released before the next read is still reported once, then released', () => {
    const s = new NativePadSource();
    s.handle(msg(1, 'Pad'));
    s.pads();
    s.handle(msg(1, 'Pad', [0]));
    s.handle(msg(1, 'Pad'));                         // down and up between two polls
    expect(s.pads()[0]!.buttons[0]!.pressed).toBe(true);
    expect(s.pads()[0]!.buttons[0]!.pressed).toBe(false);
    expect(s.padCount()).toBe(1);
  });
  it('a held button stays pressed across reads and a release shows on the next read', () => {
    const s = new NativePadSource();
    s.handle(msg(1, 'Pad', [1]));
    expect(s.pads()[0]!.buttons[1]!.pressed).toBe(true);
    expect(s.pads()[0]!.buttons[1]!.pressed).toBe(true);
    s.handle(msg(1, 'Pad'));
    expect(s.pads()[0]!.buttons[1]!.pressed).toBe(false);
  });
  it('through PadInput a sub-frame tap of A fires exactly one A', () => {
    const src = new NativePadSource();
    const off = registerPadSource(src);
    const input = new PadInput({ getPads: () => [], storage: mem(), target: null });
    src.handle(msg(5, 'Retroid Pocket Controller'));
    input.poll(0);
    src.handle(msg(5, 'Retroid Pocket Controller', [0]));
    src.handle(msg(5, 'Retroid Pocket Controller'));
    expect(input.poll(16).actions).toEqual(['a']);
    expect(input.poll(32).actions).toEqual([]);
    off();
  });
});

describe('PadInput with a native source', () => {
  function setup(web: unknown[] = []) {
    const src = new NativePadSource();
    const off = registerPadSource(src);
    const input = new PadInput({ getPads: () => web as never, storage: mem(), target: null });
    return { src, input, off };
  }
  it('a native-only pad (a handheld whose controls never reach the Gamepad API) drives the input and shows as connected', () => {
    const { src, input, off } = setup();
    expect(input.connected).toBe(false);
    src.handle(msg(3, 'Retroid Pocket Controller'));
    expect(input.connected).toBe(true);
    input.poll(0);
    src.handle(msg(3, 'Retroid Pocket Controller', [0]));
    expect(input.poll(10).actions).toEqual(['a']);
    src.handle(msg(3, 'Retroid Pocket Controller', [], [0, 0, 1, 0]));
    expect(input.poll(20).analog.rx).toBe(1);
    src.handle({ id: 3, connected: false });
    expect(input.connected).toBe(false);
    off();
  });
  it('a pad present both natively and in navigator.getGamepads() is one pad, not two (no double press, one id)', () => {
    const id = 'Xbox Wireless Controller (Vendor: 045e Product: 0b13)';
    const webDown = new Set<number>();
    const web = { id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', mapping: 'standard', axes: [0, 0, 0, 0],
      get buttons() { return Array.from({ length: 17 }, (_, i) => ({ pressed: webDown.has(i) })); } };
    const { src, input, off } = setup([web]);
    src.handle(msg(9, id));
    input.poll(0);
    webDown.add(0);
    src.handle(msg(9, id, [0]));
    expect(input.poll(10).actions).toEqual(['a']);   // one A, not two
    expect(input.padId).toContain('Xbox Wireless Controller');
    off();
  });
  it('a browser-only pad still works when a native one is also connected, and both can press', () => {
    const webDown = new Set<number>();
    const web = { id: 'Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)', mapping: 'standard', axes: [0, 0, 0, 0],
      get buttons() { return Array.from({ length: 17 }, (_, i) => ({ pressed: webDown.has(i) })); } };
    const { src, input, off } = setup([web]);
    src.handle(msg(2, 'Odin Controller'));
    input.poll(0);
    src.handle(msg(2, 'Odin Controller', [3]));   // native Y
    webDown.add(4);                               // browser LB
    expect(input.poll(10).actions.sort()).toEqual(['lb', 'y']);
    off();
  });
  it('installNativePad wires window.__ggxrNativePad to the source', () => {
    const win: { __ggxrNativePad?: (m: unknown) => void } = {};
    const src = installNativePad(win);
    win.__ggxrNativePad!(msg(1, 'Test Pad'));
    expect(src.count).toBe(1);
    win.__ggxrNativePad!('garbage');
    expect(src.count).toBe(1);
  });
});
