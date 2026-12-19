// SPDX-License-Identifier: GPL-3.0-only
// Controller engine (pure, unit-tested). Gamepad API "standard" mapping is positional:
// buttons 0 south, 1 east, 2 west, 3 north, 4 LB, 5 RB, 6 LT, 7 RT, 8 Select/Back, 9 Start, 10/11 stick clicks,
// 12-15 D-pad up/down/left/right; axes 0/1 left stick, 2/3 right stick.
//
// Action names are ROLES, not physical buttons: 'a' = confirm, 'b' = next, 'x' = previous, 'y' = alternate,
// 'lb'/'rb' = previous/next test, 'start' = menu, 'select' = info/HUD, 'close' = hold-to-close. Which physical button
// produces a role comes from PadConfig (default bindings, Nintendo A/B + X/Y swap, user remap).
import type { Gesture } from '../types';

export type PadDir = 'left' | 'right' | 'up' | 'down';
export type PadButton = 'a' | 'b' | 'x' | 'y' | 'lb' | 'rb' | 'start' | 'select';
export type PadAction = PadDir | PadButton | 'close';
/** Roles the user can bind to a button. 'close' is the hold-to-close button (may share a button with a tap role). */
export type BindAction = PadButton | 'close';
/** Role -> button index in "Xbox label space" (0 A, 1 B, 2 X, 3 Y, ...), or null = unbound. */
export type Bindings = Record<BindAction, number | null>;

export const DEAD_ZONE = 0.5;          // stick as D-pad
export const ANALOG_DEAD_ZONE = 0.15;  // stick as analog value
export const REPEAT_INITIAL_MS = 400;
export const REPEAT_INTERVAL_MS = 120;
export const CLOSE_HOLD_MS = 800;
/** Physical buttons of the Select + Start close chord. */
export const CHORD: readonly [number, number] = [8, 9];

export const BUTTON_ROLES: readonly PadButton[] = ['a', 'b', 'x', 'y', 'lb', 'rb', 'start', 'select'];
export const BIND_ROLES: readonly BindAction[] = [...BUTTON_ROLES, 'close'];
export const DEFAULT_BINDINGS: Readonly<Bindings> = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, start: 9, select: 8, close: 1 };

export interface PadConfig { bindings: Bindings; nintendo: boolean; sticksAsDirs: boolean }
export const DEFAULT_CONFIG: PadConfig = { bindings: { ...DEFAULT_BINDINGS }, nintendo: false, sticksAsDirs: true };

/** Nintendo layout: A/B and X/Y swap by position (0 <-> 1, 2 <-> 3). Self-inverse. */
export const swapIdx = (i: number, nintendo: boolean): number => (nintendo && i >= 0 && i < 4 ? i ^ 1 : i);

export interface PadSnapshot { buttons: readonly boolean[]; axes: readonly number[] }

export interface Analog { lx: number; ly: number; rx: number; ry: number }
export const NO_ANALOG: Analog = { lx: 0, ly: 0, rx: 0, ry: 0 };

/** Previous-state memory. dirs[d] is null when not held, else the time of the next auto-repeat
 *  (Infinity = held when first seen, suppressed until released). */
export interface PadTracker {
  dirs: Record<PadDir, number | null>;
  down: boolean[];            // physical button state
  since: (number | null)[];   // press time of deferred buttons
  consumed: boolean[];        // press already used (hold-close / chord / held at start): no tap on release
}

export interface PadStep {
  tracker: PadTracker | null;
  actions: PadAction[];
  analog: Analog;
  /** 0..1 while the close button is held (1 fires 'close'), else 0. */
  closeProgress: number;
}

const DIRS: PadDir[] = ['up', 'down', 'left', 'right'];
const NBTN = 17;

/** Convert a browser Gamepad (or look-alike) to a snapshot. Returns null unless it has the standard mapping. */
export function snapshotOf(pad: { mapping?: string; buttons: ArrayLike<{ pressed: boolean }>; axes: ArrayLike<number> } | null | undefined): PadSnapshot | null {
  if (!pad || pad.mapping !== 'standard') return null;
  return { buttons: Array.from(pad.buttons, (b) => !!b?.pressed), axes: Array.from(pad.axes, (v) => (Number.isFinite(v) ? v : 0)) };
}

/** Directions currently held (D-pad plus, optionally, the left stick beyond the dead zone; the stick counts only its dominant axis). */
export function heldDirs(s: PadSnapshot, sticksAsDirs = true): Record<PadDir, boolean> {
  const b = (i: number) => !!s.buttons[i];
  const x = sticksAsDirs ? (s.axes[0] ?? 0) : 0;
  const y = sticksAsDirs ? (s.axes[1] ?? 0) : 0;
  const horiz = Math.abs(x) > DEAD_ZONE && Math.abs(x) >= Math.abs(y);
  const vert = Math.abs(y) > DEAD_ZONE && Math.abs(y) > Math.abs(x);
  return {
    up: b(12) || (vert && y < 0),
    down: b(13) || (vert && y > 0),
    left: b(14) || (horiz && x < 0),
    right: b(15) || (horiz && x > 0),
  };
}

/** Radial dead zone with rescale: |v| <= dz gives 0, full deflection gives 1 (direction kept). */
export function radial(x: number, y: number, dz = ANALOG_DEAD_ZONE): [number, number] {
  const m = Math.hypot(x, y);
  if (!(m > dz)) return [0, 0];
  const k = Math.min(1, (m - dz) / (1 - dz)) / m;
  return [x * k, y * k];
}

export function analogOf(s: PadSnapshot): Analog {
  const [lx, ly] = radial(s.axes[0] ?? 0, s.axes[1] ?? 0);
  const [rx, ry] = radial(s.axes[2] ?? 0, s.axes[3] ?? 0);
  return { lx, ly, rx, ry };
}

function emptyTracker(): PadTracker {
  return { dirs: { left: null, right: null, up: null, down: null }, down: Array(NBTN).fill(false), since: Array(NBTN).fill(null), consumed: Array(NBTN).fill(false) };
}

/** Physical button index of a role (after the layout swap), or -1. */
export function physOf(cfg: PadConfig, role: BindAction): number {
  const i = cfg.bindings[role];
  return i === null || i === undefined ? -1 : swapIdx(i, cfg.nintendo);
}

/** (previous state, current state, time) -> actions. Roles fire on press, except buttons that can also hold or chord
 *  (the close button, Select and Start): those fire when released, if the press did not turn into a close. Directions
 *  fire on press and then repeat (400 ms, then every 120 ms). The first sample after connect/focus only records state
 *  (nothing held fires). Pass cur = null when no pad is available: the tracker resets. */
export function stepPad(prev: PadTracker | null, cur: PadSnapshot | null, now: number, cfg: PadConfig = DEFAULT_CONFIG): PadStep {
  if (!cur) return { tracker: null, actions: [], analog: NO_ANALOG, closeProgress: 0 };
  const held = heldDirs(cur, cfg.sticksAsDirs);
  const next = emptyTracker();
  const actions: PadAction[] = [];
  const first = prev === null;
  for (const d of DIRS) {
    if (!held[d]) continue;
    const was = prev?.dirs[d] ?? null;
    if (first) next.dirs[d] = Infinity;
    else if (was === null) { actions.push(d); next.dirs[d] = now + REPEAT_INITIAL_MS; }
    else if (was !== Infinity && now >= was) { actions.push(d); next.dirs[d] = now + REPEAT_INTERVAL_MS; }
    else next.dirs[d] = was;
  }

  const closeIdx = physOf(cfg, 'close');
  const deferred = new Set<number>([CHORD[0], CHORD[1], physOf(cfg, 'select'), physOf(cfg, 'start')]);
  if (closeIdx >= 0) deferred.add(closeIdx);
  deferred.delete(-1);

  const rolesAt = (i: number): PadButton[] => BUTTON_ROLES.filter((r) => physOf(cfg, r) === i);
  const fire = (i: number): void => { for (const r of rolesAt(i)) actions.push(r); };
  let closeProgress = 0;

  for (let i = 0; i < NBTN; i++) {
    const down = !!cur.buttons[i];
    const was = !first && prev!.down[i];
    next.down[i] = down;
    next.since[i] = prev?.since[i] ?? null;
    next.consumed[i] = prev?.consumed[i] ?? false;
    const pressed = down && !was;
    const released = !down && was;
    if (!deferred.has(i)) { if (pressed && !first) fire(i); continue; }
    if (pressed || (down && first)) { next.since[i] = now; next.consumed[i] = first; }
    if (down && i === closeIdx && !next.consumed[i]) {
      const p = Math.min(1, (now - (next.since[i] ?? now)) / CLOSE_HOLD_MS);
      if (p >= 1) { actions.push('close'); next.consumed[i] = true; } else closeProgress = Math.max(closeProgress, p);
    }
    if (released) {
      if (!prev!.consumed[i]) fire(i);
      next.since[i] = null; next.consumed[i] = false;
    }
  }
  // Select + Start chord: close at once, and neither button also taps.
  const chordPressed = (cur.buttons[CHORD[0]] && cur.buttons[CHORD[1]]) && !first && !(prev!.down[CHORD[0]] && prev!.down[CHORD[1]]);
  if (chordPressed) {
    actions.push('close');
    next.consumed[CHORD[0]] = true; next.consumed[CHORD[1]] = true;
  }
  return { tracker: next, actions, analog: analogOf(cur), closeProgress };
}

// --- analog helpers (scrub and value adjust) --------------------------------------------------------------------------

export interface ScrubCfg { maxRate: number; accel: number; accelSec: number }
/** Left stick: up to 30 s of media per second at full deflection, ramping to 2x after 1.5 s of holding. Right stick: fine. */
export const SCRUB_COARSE: ScrubCfg = { maxRate: 30, accel: 2, accelSec: 1.5 };
export const SCRUB_FINE: ScrubCfg = { maxRate: 2, accel: 1.5, accelSec: 1.5 };

/** Speed multiplier from how long the stick has been held out (1 .. cfg.accel). */
export const accelFactor = (heldSec: number, cfg: ScrubCfg): number => 1 + (cfg.accel - 1) * Math.min(1, Math.max(0, heldSec) / cfg.accelSec);

/** Seconds to move for deflection v (-1..1, already dead-zoned), frame time dt (s) and time held (s). Proportional to v. */
export const scrubDelta = (v: number, dtSec: number, heldSec: number, cfg: ScrubCfg): number => v * cfg.maxRate * dtSec * accelFactor(heldSec, cfg);

export interface HoldState { heldSec: number }
/** Track how long a stick has been out of the dead zone (resets on release). */
export function trackHold(s: HoldState, v: number, dtSec: number): void {
  s.heldSec = v !== 0 ? s.heldSec + dtSec : 0;
}

/** Stick flick / hold auto-repeat for stepping values: first step when |v| crosses 0.5, then repeats; faster with
 *  deflection and with hold time. */
export interface RepeatState { dir: -1 | 0 | 1; nextAt: number; since: number }
export const REPEAT_START_MS = 450;
export const REPEAT_MIN_MS = 45;
export function repeatInterval(heldMs: number, mag: number): number {
  const base = 260 - 140 * Math.min(1, Math.max(0, mag));            // 260 ms at the threshold, 120 ms at full
  const accel = Math.max(0.25, 1 - Math.max(0, heldMs - REPEAT_START_MS) / 2400); // down to 4x faster after ~2 s more
  return Math.max(REPEAT_MIN_MS, base * accel);
}
export function stepRepeat(prev: RepeatState | null, v: number, now: number, threshold = 0.5): { state: RepeatState | null; steps: number } {
  const dir: -1 | 0 | 1 = v > threshold ? 1 : v < -threshold ? -1 : 0;
  if (dir === 0) return { state: null, steps: 0 };
  if (!prev || prev.dir !== dir) return { state: { dir, nextAt: now + REPEAT_START_MS, since: now }, steps: dir };
  if (now >= prev.nextAt) return { state: { dir, since: prev.since, nextAt: now + repeatInterval(now - prev.since, Math.abs(v)) }, steps: dir };
  return { state: prev, steps: 0 };
}

// --- test window -----------------------------------------------------------------------------------------------

export type TestEffect =
  | { kind: 'gesture'; gesture: Gesture }
  | { kind: 'close' }
  | { kind: 'hud' }
  | { kind: 'menu' }
  | { kind: 'key'; key: string; code: string }
  | { kind: 'view'; delta: -1 | 1 };  // previous/next test (or view of a suite)

/** Actions -> effects in the test window. While the photosensitivity gate is open only a B tap (cancel) and the close
 *  hold / chord do anything: a controller can never pass the gate (that needs the on-screen button or Enter). */
export function testEffects(actions: readonly PadAction[], gateOpen: boolean): TestEffect[] {
  const out: TestEffect[] = [];
  for (const a of actions) {
    if (gateOpen) { if (a === 'b' || a === 'close') out.push({ kind: 'close' }); continue; }
    switch (a) {
      case 'left': case 'x': out.push({ kind: 'gesture', gesture: 'swipe-right' }); break; // previous
      case 'right': case 'b': out.push({ kind: 'gesture', gesture: 'swipe-left' }); break;  // next
      case 'up': out.push({ kind: 'gesture', gesture: 'swipe-up' }); break;
      case 'down': out.push({ kind: 'gesture', gesture: 'swipe-down' }); break;
      case 'a': out.push({ kind: 'gesture', gesture: 'tap' }); break;
      case 'close': out.push({ kind: 'close' }); break;
      case 'select': out.push({ kind: 'hud' }); break;
      case 'y': out.push({ kind: 'key', key: 't', code: 'KeyT' }); break;
      case 'start': out.push({ kind: 'menu' }); break;
      case 'lb': out.push({ kind: 'view', delta: -1 }); break;
      case 'rb': out.push({ kind: 'view', delta: 1 }); break;
    }
  }
  return out;
}

// --- panel -----------------------------------------------------------------------------------------------------

export type PanelEffect =
  | { kind: 'move'; delta: -1 | 1 }      // previous / next test in the list
  | { kind: 'focus'; delta: -1 | 1 }     // previous / next control of the settings form
  | { kind: 'activate' }                 // A: press the focused control, else open the test
  | { kind: 'view'; delta: -1 | 1 }      // previous / next view tab of a suite
  | { kind: 'home' }                     // Start: menu (start screen)
  | { kind: 'info' }                     // Select: info panel
  | { kind: 'close' }
  | { kind: 'display'; delta: -1 | 1 };

export function panelEffects(actions: readonly PadAction[]): PanelEffect[] {
  const out: PanelEffect[] = [];
  for (const a of actions) {
    switch (a) {
      case 'up': case 'lb': out.push({ kind: 'move', delta: -1 }); break;
      case 'down': case 'rb': out.push({ kind: 'move', delta: 1 }); break;
      case 'left': out.push({ kind: 'focus', delta: -1 }); break;
      case 'right': out.push({ kind: 'focus', delta: 1 }); break;
      case 'a': out.push({ kind: 'activate' }); break;
      case 'x': out.push({ kind: 'view', delta: -1 }); break;
      case 'b': out.push({ kind: 'view', delta: 1 }); break;
      case 'y': out.push({ kind: 'display', delta: 1 }); break;
      case 'start': out.push({ kind: 'home' }); break;
      case 'select': out.push({ kind: 'info' }); break;
      case 'close': out.push({ kind: 'close' }); break;
    }
  }
  return out;
}
