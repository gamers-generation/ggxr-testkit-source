// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  analogOf, DEFAULT_CONFIG, heldDirs, padModeOf, panelEffects, radial, repeatInterval, snapshotOf, stepPad, stepRepeat,
  swapIdx, testEffects, type PadAction, type PadConfig, type PadSnapshot, type PadTracker, type RepeatState,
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
  it('B fires on press (no hold-to-close); Start and Select fire on release because they chord', () => {
    const r = run([...tap(1, 10), ...tap(9, 200), ...tap(8, 400)], primed());
    expect(r).toEqual([[10, ['b']], [260, ['start']], [460, ['swap']]]);
  });
  it('a button held when first seen never fires', () => {
    expect(run([[0, snap({ pressed: [1] })], [100, snap({ pressed: [1] })], [200, idle]])).toEqual([]);
  });
});

describe('stepPad: closing', () => {
  it('holding any single button never closes', () => {
    for (const i of [0, 1, 2, 3]) {
      const seq: [number, PadSnapshot][] = [];
      for (let t = 10; t <= 3000; t += 10) seq.push([t, snap({ pressed: [i] })]);
      expect(run(seq, primed()).flatMap(([, a]) => a)).not.toContain('close');
    }
  });
  it('Select + Start closes at once and neither also taps', () => {
    const r = run([[10, snap({ pressed: [8] })], [20, snap({ pressed: [8, 9] })], [30, snap({ pressed: [9] })], [40, idle]], primed());
    expect(r).toEqual([[20, ['close']]]);
  });
  it('LT is the alternate view', () => {
    expect(stepPad(primed(), snap({ pressed: [6] }), 5).actions).toEqual(['alt']);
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
    expect(stepPad(primed(NIN), snap({ pressed: [0] }), 5, NIN).actions).toEqual(['b']); // south (printed B) = next / back
  });
  it('a remapped role follows its new button, the old one does nothing', () => {
    const cfg: PadConfig = { ...DEFAULT_CONFIG, bindings: { ...DEFAULT_CONFIG.bindings, a: 4, lb: 0 } };
    expect(stepPad(primed(cfg), snap({ pressed: [4] }), 5, cfg).actions).toEqual(['a']);
    expect(stepPad(primed(cfg), snap({ pressed: [0] }), 5, cfg).actions).toEqual(['lb']);
  });
  it('a role bound to a button that is not Select/Start fires on press', () => {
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
});

describe('media mode (players)', () => {
  const media: PadConfig = { ...DEFAULT_CONFIG, media: true };
  it('the left stick is not a D-pad: no actions, only the analog value', () => {
    const r = stepPad(primed(media), snap({ x: 1 }), 5, media);
    expect(r.actions).toEqual([]);
    expect(r.analog.lx).toBe(1);
    expect(stepPad(primed(media), snap({ y: -1 }), 5, media).actions).toEqual([]);
  });
  it('D-pad left / right come out as a fully pushed stick (they seek), up / down stay actions (volume)', () => {
    const l = stepPad(primed(media), snap({ pressed: [14] }), 5, media);
    expect(l.actions).toEqual([]);
    expect(l.analog).toEqual({ lx: -1, ly: 0, rx: 0, ry: 0 });
    expect(stepPad(primed(media), snap({ pressed: [15] }), 5, media).analog.lx).toBe(1);
    expect(stepPad(primed(media), snap({ pressed: [12] }), 5, media).actions).toEqual(['up']);
    expect(stepPad(primed(media), snap({ pressed: [13] }), 5, media).actions).toEqual(['down']);
    expect(stepPad(null, snap({ pressed: [15] }), 0, media).analog.lx).toBe(0); // held when first seen
  });
  it('the three players use it; every other test does not', () => {
    expect(['movie-player', 'music-player', 'hdr-patterns', 'gradients', null].map((id) => padModeOf(id))).toEqual(['movie', 'player', 'player', 'test', 'test']);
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
  it('maps the test-window controls: A does, Y goes back', () => {
    const e = testEffects(['left', 'right', 'up', 'down', 'a', 'x', 'b', 'y', 'close', 'select', 'alt', 'start', 'lb', 'rb'], false);
    expect(e).toEqual([
      { kind: 'gesture', gesture: 'swipe-right' }, { kind: 'gesture', gesture: 'swipe-left' },
      { kind: 'gesture', gesture: 'swipe-up' }, { kind: 'gesture', gesture: 'swipe-down' },
      { kind: 'gesture', gesture: 'tap' },
      { kind: 'gesture', gesture: 'swipe-right' }, { kind: 'gesture', gesture: 'swipe-left' }, // X previous, B next
      { kind: 'close' }, { kind: 'close' }, { kind: 'hud' },
      { kind: 'key', key: 't', code: 'KeyT' }, { kind: 'menu' },
      { kind: 'view', delta: -1 }, { kind: 'view', delta: 1 },
    ]);
  });
  it('players: LT does nothing; LB / RB step views in Audio and playlists in the Movie player', () => {
    expect(testEffects(['alt', 'lb', 'rb'], false, 'player')).toEqual([{ kind: 'view', delta: -1 }, { kind: 'view', delta: 1 }]);
    expect(testEffects(['lb', 'rb'], false, 'movie')).toEqual([{ kind: 'key', key: 'PageUp', code: 'PageUp' }, { kind: 'key', key: 'PageDown', code: 'PageDown' }]);
  });
  it('flash warning: A does nothing, B and Y cancel; a controller can never accept it', () => {
    const all: PadAction[] = ['left', 'right', 'up', 'down', 'a', 'b', 'x', 'y', 'lb', 'rb', 'alt', 'start', 'select', 'close'];
    for (const mode of ['test', 'player', 'movie'] as const) {
      for (const a of all) {
        const e = testEffects([a], true, mode);
        expect(e).toEqual(a === 'b' || a === 'y' || a === 'close' ? [{ kind: 'close' }] : []);
      }
    }
    expect(testEffects(['a', 'start', 'select'], true)).toEqual([]);
  });
});

describe('panelEffects', () => {
  it('moves the focus, activates, goes back (B and Y), favourites, switches views, home, info, close', () => {
    expect(panelEffects(['up', 'down', 'left', 'right', 'ok', 'back', 'y', 'x', 'lb', 'rb', 'alt', 'start', 'select', 'close'])).toEqual([
      { kind: 'focus', dir: 'up' }, { kind: 'focus', dir: 'down' }, { kind: 'focus', dir: 'left' }, { kind: 'focus', dir: 'right' },
      { kind: 'activate' }, { kind: 'back' }, { kind: 'back' }, { kind: 'favourite' },
      { kind: 'view', delta: -1 }, { kind: 'view', delta: 1 },
      { kind: 'home' }, { kind: 'info' }, { kind: 'close' },
    ]);
  });
});

describe('menu buttons', () => {
  const press = (phys: number, over: Partial<typeof DEFAULT_CONFIG>) => {
    const none = { buttons: Array(17).fill(false) as boolean[], axes: [0, 0, 0, 0] };
    const cfg = { ...DEFAULT_CONFIG, ...over };
    const first = stepPad(null, none, 0, cfg);
    return stepPad(first.tracker, { ...none, buttons: none.buttons.map((_, i) => i === phys) }, 16, cfg).actions;
  };
  it('A and B give confirm and back in menus, and only the test roles in tests', () => {
    expect([press(0, { menu: true }), press(1, { menu: true })]).toEqual([['ok'], ['back']]);
    expect([press(0, {}), press(1, {})]).toEqual([['a'], ['b']]);
  });
  it('follow the Nintendo layout like the other face buttons', () => {
    expect([press(1, { menu: true, nintendo: true }), press(0, { menu: true, nintendo: true })]).toEqual([['ok'], ['back']]);
  });
  it('win over another role on the same button in menus, and leave it alone in tests', () => {
    const bindings = { ...DEFAULT_CONFIG.bindings, ok: 2 };
    expect(press(2, { menu: true, bindings })).toEqual(['ok']);
    expect(press(2, { bindings })).toEqual(['x']);
    expect(press(0, { menu: true, bindings })).toEqual([]); // the old button does nothing in menus now
    expect(press(3, { menu: true, bindings })).toEqual(['y']);
  });
});

describe('swap displays binding', () => {
  it('is Select by default, info is RT, and both reach the panel and the test window', () => {
    expect(DEFAULT_CONFIG.bindings.swap).toBe(8);
    expect(DEFAULT_CONFIG.bindings.select).toBe(7);
    expect(testEffects(['swap'], false)).toEqual([{ kind: 'swap' }]);
    expect(panelEffects(['swap'])).toEqual([{ kind: 'swap' }]);
  });
  it('behind the photosensitivity warning can move it but never confirm it', () => {
    const e = testEffects(['a', 'start', 'select', 'swap', 'x'], true);
    expect(e).toEqual([{ kind: 'swap' }]);
  });
  const all = (seq: [number, PadSnapshot][], cfg: PadConfig = DEFAULT_CONFIG) => run(seq, primed(cfg), cfg).flatMap(([, a]) => a);
  it('Select alone swaps once, on release', () => {
    expect(run(tap(8, 10), primed())).toEqual([[70, ['swap']]]);
  });
  it('holding Select never repeats the swap', () => {
    const seq: [number, PadSnapshot][] = [];
    for (let t = 10; t <= 3000; t += 10) seq.push([t, snap({ pressed: [8] })]);
    expect(all(seq)).toEqual([]);
    expect(all([...seq, [3010, idle], [3020, idle]])).toEqual(['swap']);
  });
  it('Select + Start closes and never swaps, in both press orders and with staggered release', () => {
    for (const nintendo of [false, true]) {
      const cfg: PadConfig = { ...DEFAULT_CONFIG, nintendo };
      for (const [first, second] of [[8, 9], [9, 8]]) {
        for (const left of [8, 9]) {
          expect(all([[10, snap({ pressed: [first!] })], [20, snap({ pressed: [8, 9] })], [200, snap({ pressed: [left] })], [400, idle]], cfg)).toEqual(['close']);
        }
      }
      expect(all([[10, snap({ pressed: [8, 9] })], [50, idle]], cfg)).toEqual(['close']); // both in one sample
    }
  });
  it('RT shows info on press', () => {
    expect(stepPad(primed(), snap({ pressed: [7] }), 5).actions).toEqual(['select']);
  });
});
