// SPDX-License-Identifier: GPL-3.0-only
// Controller engine (pure, unit-tested). Gamepad API "standard" mapping is positional:
// buttons 0 south, 1 east, 2 west, 3 north, 4 LB, 5 RB, 6 LT, 7 RT, 8 Select/View/Create/-, 9 Start, 10/11 stick clicks,
// 12-15 D-pad up/down/left/right; axes 0/1 left stick, 2/3 right stick.
//
// Action names are ROLES, not physical buttons: 'a' = confirm, 'b' = next (Back in menus), 'x' = previous (Favourite in
// lists), 'y' = Back, 'alt' = alternate view (LT), 'lb'/'rb' = previous/next view or test, 'start' = menu, 'select' =
// info/HUD (RT by default), 'swap' = swap displays (Select by default). 'close' is not a button of its own: it is the
// Select + Start chord. Which physical
// button produces a role comes from PadConfig (default bindings, Nintendo A/B + X/Y swap, user remap).
// Menus have their own two roles, 'ok' (A) and 'back' (B), bound apart from the buttons used in tests: in menu mode
// (PadConfig.menu) those two buttons give 'ok' and 'back' only, and the test roles 'a' and 'b' give nothing.
// One rule everywhere (P5.0 section 4): A does, Y goes back (B too in menus).
import type { Gesture } from '../types';

export type PadDir = 'left' | 'right' | 'up' | 'down';
export type PadButton = 'ok' | 'back' | 'a' | 'b' | 'x' | 'y' | 'lb' | 'rb' | 'alt' | 'start' | 'select' | 'swap';
export type PadAction = PadDir | PadButton | 'close';
/** Roles the user can bind to a button. */
export type BindAction = PadButton;
/** Role -> button index in "Xbox label space" (0 A, 1 B, 2 X, 3 Y, ...), or null = unbound. */
export type Bindings = Record<BindAction, number | null>;

export const DEAD_ZONE = 0.5;          // stick as D-pad
export const ANALOG_DEAD_ZONE = 0.15;  // stick as analog value
export const REPEAT_INITIAL_MS = 400;
export const REPEAT_INTERVAL_MS = 120;
/** Physical buttons of the Select + Start close chord. */
export const CHORD: readonly [number, number] = [8, 9];

/** The two menu buttons. They may share a button with the other roles, but not with each other. */
export const MENU_ROLES: readonly BindAction[] = ['ok', 'back'];
/** Everything else: used in tests, and (apart from a and b) in menus too. */
export const TEST_ROLES: readonly BindAction[] = ['a', 'b', 'x', 'y', 'lb', 'rb', 'alt', 'start', 'select', 'swap'];
export const BIND_ROLES: readonly BindAction[] = [...MENU_ROLES, ...TEST_ROLES];
export const DEFAULT_BINDINGS: Readonly<Bindings> = { ok: 0, back: 1, a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, alt: 6, start: 9, select: 7, swap: 8 };

/** menu: a menu or dialog is on screen (see MENU_ROLES). media: a player is on screen, so the sticks seek (not D-pad moves) and D-pad left / right seek like the stick. */
export interface PadConfig { bindings: Bindings; nintendo: boolean; sticksAsDirs: boolean; media?: boolean; menu?: boolean }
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
  consumed: boolean[];        // press already used (chord / held at start): no tap on release
}

export interface PadStep {
  tracker: PadTracker | null;
  actions: PadAction[];
  analog: Analog;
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
  return { dirs: { left: null, right: null, up: null, down: null }, down: Array(NBTN).fill(false), consumed: Array(NBTN).fill(false) };
}

/** Physical button index of a role (after the layout swap), or -1. */
export function physOf(cfg: PadConfig, role: BindAction): number {
  const i = cfg.bindings[role];
  return i === null || i === undefined ? -1 : swapIdx(i, cfg.nintendo);
}

/** The roles a physical button gives right now. */
export function rolesOf(cfg: PadConfig, phys: number): BindAction[] {
  const on = (r: BindAction): boolean => physOf(cfg, r) === phys;
  if (!cfg.menu) return TEST_ROLES.filter(on);
  const m = MENU_ROLES.filter(on);
  return m.length ? m : TEST_ROLES.filter((r) => r !== 'a' && r !== 'b' && on(r));
}

/** (previous state, current state, time) -> actions. Roles fire on press, except whatever role sits on the two close chord
 *  buttons (Select and Start, by default swap and menu): that fires once when released, if the press did not turn into a
 *  close. Directions fire on press and then repeat (400 ms,
 *  then every 120 ms). The first sample after connect/focus only records state (nothing held fires). Pass cur = null when
 *  no pad is available: the tracker resets. In media mode the left stick is not a D-pad, and D-pad left / right come out
 *  as a fully pushed stick so that they seek exactly like it. */
export function stepPad(prev: PadTracker | null, cur: PadSnapshot | null, now: number, cfg: PadConfig = DEFAULT_CONFIG): PadStep {
  if (!cur) return { tracker: null, actions: [], analog: NO_ANALOG };
  const held = heldDirs(cur, cfg.sticksAsDirs && !cfg.media);
  const next = emptyTracker();
  const actions: PadAction[] = [];
  const first = prev === null;
  let analog = analogOf(cur);
  if (cfg.media) {
    const dx = first ? 0 : (cur.buttons[15] ? 1 : 0) - (cur.buttons[14] ? 1 : 0);
    if (dx !== 0) analog = { lx: dx, ly: 0, rx: 0, ry: 0 };
    held.left = false; held.right = false;
  }
  for (const d of DIRS) {
    if (!held[d]) continue;
    const was = prev?.dirs[d] ?? null;
    if (first) next.dirs[d] = Infinity;
    else if (was === null) { actions.push(d); next.dirs[d] = now + REPEAT_INITIAL_MS; }
    else if (was !== Infinity && now >= was) { actions.push(d); next.dirs[d] = now + REPEAT_INTERVAL_MS; }
    else next.dirs[d] = was;
  }

  const deferred = new Set<number>(CHORD);

  const fire = (i: number): void => { actions.push(...rolesOf(cfg, i)); };

  for (let i = 0; i < NBTN; i++) {
    const down = !!cur.buttons[i];
    const was = !first && prev!.down[i];
    next.down[i] = down;
    next.consumed[i] = prev?.consumed[i] ?? false;
    const pressed = down && !was;
    const released = !down && was;
    if (!deferred.has(i)) { if (pressed && !first) fire(i); continue; }
    if (pressed || (down && first)) next.consumed[i] = first;
    if (released) {
      if (!prev!.consumed[i]) fire(i);
      next.consumed[i] = false;
    }
  }
  // Select + Start chord: close at once, and neither button also taps.
  const chordPressed = (cur.buttons[CHORD[0]] && cur.buttons[CHORD[1]]) && !first && !(prev!.down[CHORD[0]] && prev!.down[CHORD[1]]);
  if (chordPressed) {
    actions.push('close');
    next.consumed[CHORD[0]] = true; next.consumed[CHORD[1]] = true;
  }
  return { tracker: next, actions, analog };
}

// --- analog helpers (value adjust) ----------------------------------------------------------------------------------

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
  | { kind: 'swap' }
  | { kind: 'key'; key: string; code: string }
  | { kind: 'view'; delta: -1 | 1 };  // previous/next test (or view of a suite)

/** Which mapping a test uses: 'movie' and 'player' are the media players ('movie' also has playlists on LB / RB). */
export type PadMode = 'test' | 'player' | 'movie';
export const padModeOf = (testId: string | null | undefined): PadMode =>
  testId === 'movie-player' ? 'movie' : testId === 'music-player' || testId === 'hdr-patterns' ? 'player' : 'test';

/** Actions -> effects in the test window. While the photosensitivity gate is open only B or Y (cancel), the Select + Start
 *  chord and Swap displays (which moves the warning and leaves it up) do anything: a controller can never pass the gate
 *  (that needs the on-screen button or Enter). In the players D-pad left / right arrive as stick values (stepPad). */
export function testEffects(actions: readonly PadAction[], gateOpen: boolean, mode: PadMode = 'test'): TestEffect[] {
  const out: TestEffect[] = [];
  for (const a of actions) {
    if (gateOpen) {
      if (a === 'back' || a === 'b' || a === 'y' || a === 'close') out.push({ kind: 'close' });
      else if (a === 'swap') out.push({ kind: 'swap' });
      continue;
    }
    switch (a) {
      case 'left': case 'x': out.push({ kind: 'gesture', gesture: 'swipe-right' }); break; // previous
      case 'right': case 'b': out.push({ kind: 'gesture', gesture: 'swipe-left' }); break;  // next
      case 'up': out.push({ kind: 'gesture', gesture: 'swipe-up' }); break;
      case 'down': out.push({ kind: 'gesture', gesture: 'swipe-down' }); break;
      case 'a': out.push({ kind: 'gesture', gesture: 'tap' }); break;
      case 'y': case 'close': out.push({ kind: 'close' }); break;
      case 'select': out.push({ kind: 'hud' }); break;
      case 'alt': if (mode === 'test') out.push({ kind: 'key', key: 't', code: 'KeyT' }); break;
      case 'start': out.push({ kind: 'menu' }); break;
      case 'swap': out.push({ kind: 'swap' }); break;
      case 'lb': case 'rb': {
        const delta = a === 'lb' ? -1 : 1;
        if (mode === 'movie') out.push({ kind: 'key', key: delta < 0 ? 'PageUp' : 'PageDown', code: delta < 0 ? 'PageUp' : 'PageDown' });
        else out.push({ kind: 'view', delta });
        break;
      }
    }
  }
  return out;
}

// --- panel -----------------------------------------------------------------------------------------------------

export type PanelEffect =
  | { kind: 'focus'; dir: PadDir }       // spatial focus across the whole panel
  | { kind: 'activate' }                 // A
  | { kind: 'back' }                     // B or Y
  | { kind: 'favourite' }                // X
  | { kind: 'view'; delta: -1 | 1 }      // previous / next view tab
  | { kind: 'home' }                     // Start: the start screen
  | { kind: 'info' }                     // the 'select' role (RT): info panel
  | { kind: 'close' }
  | { kind: 'swap' };

export function panelEffects(actions: readonly PadAction[]): PanelEffect[] {
  const out: PanelEffect[] = [];
  for (const a of actions) {
    switch (a) {
      case 'up': case 'down': case 'left': case 'right': out.push({ kind: 'focus', dir: a }); break;
      case 'ok': out.push({ kind: 'activate' }); break;
      case 'back': case 'y': out.push({ kind: 'back' }); break;
      case 'x': out.push({ kind: 'favourite' }); break;
      case 'lb': out.push({ kind: 'view', delta: -1 }); break;
      case 'rb': out.push({ kind: 'view', delta: 1 }); break;
      case 'start': out.push({ kind: 'home' }); break;
      case 'select': out.push({ kind: 'info' }); break;
      case 'swap': out.push({ kind: 'swap' }); break;
      case 'close': out.push({ kind: 'close' }); break;
    }
  }
  return out;
}
