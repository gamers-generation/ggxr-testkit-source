// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { PadInput } from './padinput';
import { STORAGE_KEY } from './padconfig';

class FakeTarget {
  l: Record<string, ((e: any) => void)[]> = {};
  addEventListener(t: string, f: (e: any) => void) { (this.l[t] ??= []).push(f); }
  fire(t: string, e: unknown = {}) { for (const f of this.l[t] ?? []) f(e); }
}
const mem = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };

/** A fake Gamepad whose pressed buttons the test changes. */
function fakePad(id: string, mapping = 'standard') {
  const held = new Set<number>();
  const axes = [0, 0, 0, 0];
  return {
    held, axes,
    get pad() { return { id, mapping, axes: [...axes], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: held.has(i) })) }; },
  };
}
function setup(id = 'Xbox Wireless Controller', st = mem()) {
  const t = new FakeTarget();
  const fp = fakePad(id);
  const input = new PadInput({ getPads: () => [null, fp.pad], storage: st, target: t });
  t.fire('gamepadconnected', { gamepad: { id } });
  return { t, fp, input, st };
}

describe('PadInput', () => {
  it('has no input and is not connected until a pad connects; disconnect hides it again', () => {
    const t = new FakeTarget();
    const input = new PadInput({ getPads: () => [fakePad('x').pad], storage: mem(), target: t });
    expect(input.connected).toBe(false);
    expect(input.poll(0).actions).toEqual([]);
    t.fire('gamepadconnected', { gamepad: { id: 'x' } });
    expect(input.connected).toBe(true);
    t.fire('gamepaddisconnected', {});
    expect(input.connected).toBe(false);
  });
  it('a non-standard mapping gives no input', () => {
    const t = new FakeTarget();
    const fp = fakePad('Mystery', '');
    const input = new PadInput({ getPads: () => [fp.pad], storage: mem(), target: t });
    t.fire('gamepadconnected', { gamepad: { id: 'Mystery' } });
    input.poll(0); fp.held.add(0);
    expect(input.poll(10)).toMatchObject({ actions: [], connected: false });
  });
  it('turns button presses into roles and exposes analog', () => {
    const { fp, input } = setup();
    input.poll(0);
    fp.held.add(0);
    expect(input.poll(10).actions).toEqual(['a']);
    fp.held.clear(); fp.held.add(1); fp.axes[2] = 1;
    const f = input.poll(20);
    expect(f.analog.rx).toBe(1);
    expect(f.actions).toEqual(['b']); // on press
    expect(input.poll(20 + 800).actions).toEqual([]);
  });
  it('auto layout follows the connected pad id; a Nintendo pad swaps A and B', () => {
    const { fp, input } = setup('Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)');
    expect(input.layout).toBe('nintendo');
    input.poll(0);
    fp.held.add(1); // east, printed A
    expect(input.poll(10).actions).toEqual(['a']);
    input.setLayout('xbox');
    expect(input.layout).toBe('xbox');
    fp.held.clear(); input.poll(20); fp.held.add(1);
    expect(input.poll(30).actions).toEqual(['b']); // Xbox: east is B
  });
  it('sticksAsDirs: false frees the left stick for scrubbing', () => {
    const { fp, input } = setup();
    input.poll(0);
    fp.axes[0] = 1;
    expect(input.poll(10, { sticksAsDirs: false })).toMatchObject({ actions: [], analog: { lx: 1 } });
    expect(input.poll(20, { sticksAsDirs: true }).actions).toEqual(['right']);
  });
  it('remap persists, reaches a second instance via the storage event, and Reset restores the defaults', () => {
    const { input, st } = setup();
    input.bind('a', 5);
    expect(JSON.parse(st.m.get(STORAGE_KEY)!).bindings).toMatchObject({ a: 5, rb: 0 });
    const t2 = new FakeTarget();
    const other = new PadInput({ getPads: () => [], storage: st, target: t2 });
    expect(other.getSettings().bindings.a).toBe(5); // loaded at start
    input.bind('a', 6);
    t2.fire('storage', { key: STORAGE_KEY });
    expect(other.getSettings().bindings.a).toBe(6); // the storage event makes it re-read what the other window saved
    expect(st.m.size).toBe(1);
    input.reset();
    expect(input.getSettings().bindings.a).toBe(0);
    expect(JSON.parse(st.m.get(STORAGE_KEY)!)).toMatchObject({ layout: 'auto', bindings: { a: 0 } });
  });
  it('press-to-bind: swallows input, takes the first new button (label space) and then resumes', () => {
    const { fp, input } = setup('Pro Controller 057e');
    input.poll(0);
    let got: number | null = null;
    input.capture((i) => { got = i; });
    fp.held.add(0);                       // already down when capture starts: ignored (first sample)
    expect(input.poll(5).actions).toEqual([]);
    fp.held.clear(); fp.held.add(3);      // Nintendo physical north = label Y (2)
    expect(input.poll(10).actions).toEqual([]);
    expect(got).toBe(2);
    expect(input.isCapturing).toBe(false);
    fp.held.clear();
    expect(input.poll(20).actions).toEqual([]); // primed again, nothing leaks out
  });
  it('capture can be cancelled and ignores the D-pad', () => {
    const { fp, input } = setup();
    input.poll(0);
    let got: number | null = null;
    const cancel = input.capture((i) => { got = i; });
    input.poll(1);
    fp.held.add(14);
    input.poll(2);
    expect(got).toBeNull();
    cancel();
    expect(input.isCapturing).toBe(false);
  });
  it('asks once which button is marked A, taking the raw button; PlayStation pads are not asked', () => {
    const { fp, input, st } = setup('Odin Controller');
    input.poll(0);
    expect(input.needsLayoutQuestion).toBe(true);
    let got: number | null = null;
    input.capture((i) => { got = i; }, true);
    input.poll(1);
    fp.held.add(1);
    input.poll(2);
    expect(got).toBe(1);
    input.answerLayout('nintendo');
    expect(input.layout).toBe('nintendo');
    expect(input.needsLayoutQuestion).toBe(false);
    expect(JSON.parse(st.m.get(STORAGE_KEY)!)).toMatchObject({ layout: 'nintendo', asked: true });
    input.reset();
    expect(input.needsLayoutQuestion).toBe(false); // Reset keeps the answer "was asked"
    expect(setup('DualSense Wireless Controller 054c').input.needsLayoutQuestion).toBe(false);
  });
  it('a skipped question leaves the layout automatic and is not asked again', () => {
    const { input } = setup();
    input.answerLayout(null);
    expect(input.getSettings().layout).toBe('auto');
    expect(input.needsLayoutQuestion).toBe(false);
  });
  it('demo mode shows a layout without any pad', () => {
    const input = new PadInput({ getPads: () => [], storage: mem(), target: null });
    input.setDemo('playstation');
    expect(input.connected).toBe(true);
    expect(input.layout).toBe('playstation');
  });
});
