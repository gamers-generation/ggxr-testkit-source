// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  accelFactor, analogOf, CLOSE_HOLD_MS, DEFAULT_CONFIG, heldDirs, panelEffects, radial, repeatInterval, SCRUB_COARSE, SCRUB_FINE, scrubDelta, snapshotOf, stepPad, stepRepeat,
  swapIdx, testEffects, trackHold, type PadAction, type PadConfig, type PadSnapshot, type PadTracker, type RepeatState,
} from './gamepad';

function snap(over: { pressed?: number[]; x?: number; y?: number; rx?: number; ry?: number } = {}): PadSnapshot {
  const buttons = Array.from({ length: 17 }, (_, i) => (over.pressed ?? []).includes(i));
  return { buttons, axes: [over.x ?? 0, over.y ?? 0, over.rx ?? 0, over.ry ?? 0] };
}
const idle = snap();
const NIN: PadConfig = { ...DEFAULT_CONFIG, nintendo: true };

/** Run a sequence of [time, snapshot] and collect actions with their times. */
function run(seq: [number, PadSnapshot][], start: PadTracker | null = null, cfg: PadConfig = DEFAULT_CONFIG) {
  let tr = start;
  const out: [number, PadAction[]][] = [];
  for (const [t, s] of seq) {
    const r = stepPad(tr, s, t, cfg);
    tr = r.tracker;
    if (r.actions.length) out.push([t, r.actions]);
  }
  return out;
}
const primed = (cfg: PadConfig = DEFAULT_CONFIG) => stepPad(null, idle, 0, cfg).tracker;
/** Press, hold for `ms`, release (physical index). */
const tap = (i: number, t0: number, ms = 60): [number, PadSnapshot][] => [[t0, snap({ pressed: [i] })], [t0 + ms, idle]];

describe('stepPad: buttons', () => {
  it('the first sample never fires, even with buttons held', () => {
    expect(stepPad(null, snap({ pressed: [0, 14] }), 0).actions).toEqual([]);
  });
  it('confirm fires on press and is edge-triggered', () => {
    const r = run([[10, snap({ pressed: [0] })], [20, snap({ pressed: [0] })], [500, snap({ pressed: [0] })], [510, idle], [520, snap({ pressed: [0] })]], primed());
    expect(r).toEqual([[10, ['a']], [520, ['a']]]);
  });
  it('face and shoulder roles: A confirm, Y alt, LB/RB fire on press', () => {
    expect(stepPad(primed(), snap({ pressed: [0, 3, 4, 5] }), 5).actions.sort()).toEqual(['a', 'lb', 'rb', 'y']);
  });
  it('X is previous and fires on press', () => {
    expect(stepPad(primed(), snap({ pressed: [2] }), 5).actions).toEqual(['x']);
  });
  it('B (next) and Start/Select fire when released, because they can also hold or chord', () => {
    const r = run([...tap(1, 10), ...tap(9, 200), ...tap(8, 400)], primed());
    expect(r).toEqual([[70, ['b']], [260, ['start']], [460, ['select']]]);
  });
  it('a button held when first seen never fires', () => {
    expect(run([[0, snap({ pressed: [1] })], [100, snap({ pressed: [1] })], [200, idle]])).toEqual([]);
  });
});

describe('stepPad: hold to close', () => {
  it('holding B for 0.8 s closes once and then does not also fire next', () => {
    const seq: [number, PadSnapshot][] = [];
    for (let t = 10; t <= 1500; t += 10) seq.push([t, snap({ pressed: [1] })]);
    seq.push([1510, idle]);
    const r = run(seq, primed());
    expect(r).toEqual([[810, ['close']]]); // pressed at 10, +800
  });
  it('a short press is a plain next and never closes', () => {
    expect(run(tap(1, 10, CLOSE_HOLD_MS - 50), primed())).toEqual([[10 + CLOSE_HOLD_MS - 50, ['b']]]);
  });
  it('closeProgress ramps 0..1 while held and is 0 otherwise', () => {
    const tr0 = primed();
    const a = stepPad(tr0, snap({ pressed: [1] }), 100);
    expect(a.closeProgress).toBe(0);
    const b = stepPad(a.tracker, snap({ pressed: [1] }), 100 + CLOSE_HOLD_MS / 2);
    expect(b.closeProgress).toBeCloseTo(0.5, 5);
    const c = stepPad(b.tracker, snap({ pressed: [1] }), 100 + CLOSE_HOLD_MS);
    expect(c.actions).toEqual(['close']);
    expect(c.closeProgress).toBe(0); // done
    expect(stepPad(c.tracker, idle, 2000).closeProgress).toBe(0);
  });
  it('Select + Start closes at once and neither also taps', () => {
    const r = run([[10, snap({ pressed: [8] })], [20, snap({ pressed: [8, 9] })], [30, snap({ pressed: [9] })], [40, idle]], primed());
    expect(r).toEqual([[20, ['close']]]);
  });
  it('Nintendo layout holds the physical east button... which is its A label, so hold-close moves with the swap', () => {
    // bindings.close = label B (1) -> physical 0 (south, printed B) on Nintendo
    const seq: [number, PadSnapshot][] = [];
    for (let t = 10; t <= 900; t += 10) seq.push([t, snap({ pressed: [0] })]);
    expect(run(seq, primed(NIN), NIN)).toEqual([[810, ['close']]]);
  });
  it('an unbound close button disables hold-close', () => {
    const cfg: PadConfig = { ...DEFAULT_CONFIG, bindings: { ...DEFAULT_CONFIG.bindings, close: null } };
    const seq: [number, PadSnapshot][] = [[10, snap({ pressed: [1] })]];
    for (let t = 20; t <= 1500; t += 100) seq.push([t, snap({ pressed: [1] })]);
    expect(run(seq, primed(cfg), cfg)).toEqual([[10, ['b']]]); // B is a plain press again, nothing ever closes
  });
});

describe('stepPad: layouts and bindings', () => {
  it('swapIdx swaps A/B and X/Y by position only on Nintendo', () => {
    expect([0, 1, 2, 3, 4, 9].map((i) => swapIdx(i, true))).toEqual([1, 0, 3, 2, 4, 9]);
    expect([0, 1, 2, 3].map((i) => swapIdx(i, false))).toEqual([0, 1, 2, 3]);
  });
  it('Nintendo: the east button (printed A) is confirm, the north button (printed X) is previous', () => {
    expect(stepPad(primed(NIN), snap({ pressed: [1] }), 5, NIN).actions).toEqual(['a']);
    expect(stepPad(primed(NIN), snap({ pressed: [3] }), 5, NIN).actions).toEqual(['x']);
    expect(stepPad(primed(NIN), snap({ pressed: [0] }), 5, NIN).actions).toEqual([]); // south (printed B) = next, on release
    expect(run(tap(0, 10), primed(NIN), NIN)).toEqual([[70, ['b']]]);
  });
  it('a remapped role follows its new button, the old one does nothing', () => {
    const cfg: PadConfig = { ...DEFAULT_CONFIG, bindings: { ...DEFAULT_CONFIG.bindings, a: 4, lb: 0 } };
    expect(stepPad(primed(cfg), snap({ pressed: [4] }), 5, cfg).actions).toEqual(['a']);
    expect(stepPad(primed(cfg), snap({ pressed: [0] }), 5, cfg).actions).toEqual(['lb']);
  });
  it('a role bound to a button that is not Select/Start/close fires on press', () => {
    const cfg: PadConfig = { ...DEFAULT_CONFIG, bindings: { ...DEFAULT_CONFIG.bindings, y: 10 } };
    expect(stepPad(primed(cfg), snap({ pressed: [10] }), 5, cfg).actions).toEqual(['y']);
  });
});

describe('stepPad: directions and sticks', () => {
  it('stick dead zone is 0.5 exclusive', () => {
    expect(heldDirs(snap({ x: 0.5 })).right).toBe(false);
    expect(heldDirs(snap({ x: 0.51 })).right).toBe(true);
    expect(heldDirs(snap({ x: -0.5 })).left).toBe(false);
    expect(heldDirs(snap({ y: -0.9 })).up).toBe(true);
    expect(heldDirs(snap({ y: 0.3, x: 0.3 }))).toEqual({ up: false, down: false, left: false, right: false });
  });
  it('a diagonal stick counts only its dominant axis', () => {
    expect(heldDirs(snap({ x: 0.9, y: 0.6 }))).toEqual({ up: false, down: false, left: false, right: true });
  });
  it('the left stick can be taken away from the D-pad (media scrub) while the real D-pad still works', () => {
    expect(heldDirs(snap({ x: 0.9 }), false).right).toBe(false);
    expect(heldDirs(snap({ pressed: [15] }), false).right).toBe(true);
    expect(stepPad(primed(), snap({ x: 0.9 }), 5, { ...DEFAULT_CONFIG, sticksAsDirs: false }).actions).toEqual([]);
  });
  it('directions fire once then repeat after 400 ms, then every 120 ms', () => {
    const right = snap({ pressed: [15] });
    const seq: [number, PadSnapshot][] = [];
    for (let t = 10; t <= 1000; t += 10) seq.push([t, right]);
    const times = run(seq, primed()).map(([t]) => t);
    expect(times[0]).toBe(10);
    expect(times[1]).toBe(410);
    expect(times[2]).toBe(530);
    expect(times[3]).toBe(650);
    expect(times.length).toBe(1 + 1 + Math.floor((1000 - 410) / 120));
  });
  it('releasing resets the repeat; stick and d-pad both work', () => {
    const r = run([[0, snap({ x: 0.9 })], [100, idle], [150, snap({ x: 0.9 })]], primed());
    expect(r).toEqual([[0, ['right']], [150, ['right']]]);
    expect(stepPad(primed(), snap({ pressed: [12] }), 1).actions).toEqual(['up']);
  });
  it('a direction already held when first seen does not fire until released and pressed again', () => {
    const held = snap({ pressed: [14] });
    const r = run([[0, held], [500, held], [900, held], [1000, idle], [1100, held]]);
    expect(r).toEqual([[1100, ['left']]]);
  });
  it('no pad resets the tracker', () => {
    const r = stepPad(primed(), null, 5);
    expect(r.tracker).toBeNull();
    expect(r.actions).toEqual([]);
    expect(r.closeProgress).toBe(0);
  });
});

describe('analog', () => {
  it('radial dead zone: 0 inside, 1 at full deflection, direction kept, proportional between', () => {
    expect(radial(0.1, 0.05)).toEqual([0, 0]);
    expect(radial(1, 0)).toEqual([1, 0]);
    const [x, y] = radial(-0.575, 0); // (0.575 - 0.15) / 0.85 = 0.5
    expect(x).toBeCloseTo(-0.5, 5);
    expect(y).toBe(0);
    const [dx, dy] = radial(1, 1); // clamps at the unit circle
    expect(Math.hypot(dx, dy)).toBeCloseTo(1, 5);
  });
  it('analogOf reads both sticks', () => {
    const a = analogOf(snap({ x: 1, ry: -1 }));
    expect(a).toEqual({ lx: 1, ly: 0, rx: 0, ry: -1 });
  });
  it('scrub speed is proportional to deflection and ramps with hold time', () => {
    expect(scrubDelta(0.5, 0.1, 0, SCRUB_COARSE)).toBeCloseTo(0.5 * 30 * 0.1, 6);
    expect(scrubDelta(-1, 0.1, 0, SCRUB_COARSE)).toBeCloseTo(-3, 6);
    expect(scrubDelta(1, 0.1, 0, SCRUB_FINE)).toBeLessThan(scrubDelta(1, 0.1, 0, SCRUB_COARSE) / 10);
    expect(accelFactor(0, SCRUB_COARSE)).toBe(1);
    expect(accelFactor(0.75, SCRUB_COARSE)).toBeCloseTo(1.5, 6);
    expect(accelFactor(10, SCRUB_COARSE)).toBe(2);
    expect(scrubDelta(1, 0.1, 5, SCRUB_COARSE)).toBeCloseTo(6, 6);
    expect(scrubDelta(0, 0.1, 5, SCRUB_COARSE)).toBe(0);
  });
  it('trackHold counts seconds out of the dead zone and resets on release', () => {
    const h = { heldSec: 0 };
    trackHold(h, 0.4, 0.5); trackHold(h, 0.4, 0.5);
    expect(h.heldSec).toBe(1);
    trackHold(h, 0, 0.5);
    expect(h.heldSec).toBe(0);
  });
});

describe('stepRepeat (stick as stepper)', () => {
  it('first step on crossing 0.5, a pause, then repeats that get faster the longer it is held', () => {
    let st: RepeatState | null = null;
    const times: number[] = [];
    for (let t = 0; t <= 4000; t += 10) {
      const r = stepRepeat(st, 1, t);
      st = r.state;
      if (r.steps) times.push(t);
    }
    expect(times[0]).toBe(0);
    expect(times[1]).toBeGreaterThanOrEqual(450);
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    expect(gaps[gaps.length - 1]).toBeLessThan(gaps[1]);
    expect(Math.min(...gaps.slice(1))).toBeGreaterThanOrEqual(40);
  });
  it('more deflection repeats faster; release and opposite direction reset', () => {
    expect(repeatInterval(1000, 1)).toBeLessThan(repeatInterval(1000, 0.55));
    let r = stepRepeat(null, 0.4, 0);
    expect(r).toEqual({ state: null, steps: 0 });
    r = stepRepeat(null, 0.9, 0);
    expect(r.steps).toBe(1);
    expect(stepRepeat(r.state, -0.9, 10).steps).toBe(-1);
    expect(stepRepeat(r.state, 0, 10).state).toBeNull();
  });
});

describe('snapshotOf', () => {
  it('accepts only the standard mapping', () => {
    const pad = { mapping: 'standard', buttons: [{ pressed: true }, { pressed: false }], axes: [0.2, NaN] };
    expect(snapshotOf(pad)).toEqual({ buttons: [true, false], axes: [0.2, 0] });
    expect(snapshotOf({ ...pad, mapping: '' })).toBeNull();
    expect(snapshotOf(null)).toBeNull();
  });
});

describe('testEffects', () => {
  it('maps the test-window controls', () => {
    const e = testEffects(['left', 'right', 'up', 'down', 'a', 'x', 'b', 'close', 'select', 'y', 'start', 'lb', 'rb'], false);
    expect(e).toEqual([
      { kind: 'gesture', gesture: 'swipe-right' }, { kind: 'gesture', gesture: 'swipe-left' },
      { kind: 'gesture', gesture: 'swipe-up' }, { kind: 'gesture', gesture: 'swipe-down' },
      { kind: 'gesture', gesture: 'tap' },
      { kind: 'gesture', gesture: 'swipe-right' }, { kind: 'gesture', gesture: 'swipe-left' }, // X previous, B next
      { kind: 'close' }, { kind: 'hud' },
      { kind: 'key', key: 't', code: 'KeyT' }, { kind: 'menu' },
      { kind: 'view', delta: -1 }, { kind: 'view', delta: 1 },
    ]);
  });
  it('no controller action can pass the flash gate: with the gate open only a B tap (cancel) and the close hold have any effect', () => {
    const all: PadAction[] = ['left', 'right', 'up', 'down', 'a', 'b', 'x', 'y', 'lb', 'rb', 'start', 'select', 'close'];
    for (const a of all) {
      const e = testEffects([a], true);
      expect(e).toEqual(a === 'b' || a === 'close' ? [{ kind: 'close' }] : []);
    }
    expect(testEffects(['a', 'start', 'select'], true)).toEqual([]);
  });
});

describe('panelEffects', () => {
  it('moves through the list, activates, switches views and display, home, info, close', () => {
    expect(panelEffects(['up', 'down', 'lb', 'rb', 'left', 'right', 'a', 'x', 'b', 'y', 'start', 'select', 'close'])).toEqual([
      { kind: 'move', delta: -1 }, { kind: 'move', delta: 1 }, { kind: 'move', delta: -1 }, { kind: 'move', delta: 1 },
      { kind: 'focus', delta: -1 }, { kind: 'focus', delta: 1 }, { kind: 'activate' },
      { kind: 'view', delta: -1 }, { kind: 'view', delta: 1 }, { kind: 'display', delta: 1 },
      { kind: 'home' }, { kind: 'info' }, { kind: 'close' },
    ]);
  });
});
