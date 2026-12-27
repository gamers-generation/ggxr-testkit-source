// SPDX-License-Identifier: GPL-3.0-only
// Controller seeking in the players, in steps (pure, unit-tested). A flick is one step, holding repeats and speeds up.
// Either stick: left / right = 1 s, up / down = +10 / -10 s. Only the dominant axis counts, so a diagonal fires once.
import { stepRepeat, type Analog, type RepeatState } from './gamepad';

export const SEEK_SMALL_SEC = 1;
export const SEEK_BIG_SEC = 10;
/** Deflection (after the dead zone) that starts a step, and the lower one that keeps it held (no double step from jitter). */
export const SEEK_FLICK = 0.5;
export const SEEK_RELEASE = 0.3;
/** A seek stops this short of the end, so a paused player does not fire `ended` and jump to the next item. */
export const SEEK_END_MARGIN_SEC = 0.1;

/** The axis that counts: of both sticks, the stronger dominant axis. v is positive for forward (right, or up). */
export function seekAxis(a: Analog): { axis: 'h' | 'v'; v: number } {
  const pick = (x: number, y: number): { axis: 'h' | 'v'; v: number } => (Math.abs(x) >= Math.abs(y) ? { axis: 'h', v: x } : { axis: 'v', v: -y });
  const l = pick(a.lx, a.ly);
  const r = pick(a.rx, a.ry);
  return Math.abs(r.v) > Math.abs(l.v) ? r : l;
}

export class SeekStepper {
  private axis: 'h' | 'v' = 'h';
  private repeat: RepeatState | null = null;
  private clockMs = 0;

  /** Seconds to move now (0 = nothing). Call for every stick frame, the released (all zero) one included. */
  step(a: Analog, dtSec: number): number {
    this.clockMs += Math.max(0, dtSec) * 1000;
    const { axis, v } = seekAxis(a);
    if (axis !== this.axis) { this.axis = axis; this.repeat = null; }
    const held = this.repeat !== null && Math.sign(v) === this.repeat.dir;
    const r = stepRepeat(this.repeat, v, this.clockMs, held ? SEEK_RELEASE : SEEK_FLICK);
    this.repeat = r.state;
    return r.steps * (axis === 'h' ? SEEK_SMALL_SEC : SEEK_BIG_SEC);
  }
  reset(): void { this.repeat = null; }
}

/** Position after a seek, clamped to 0..duration (unknown duration: only the start clamps). */
export function seekTarget(position: number, delta: number, duration: number): number {
  const pos = Number.isFinite(position) ? position : 0;
  const end = Number.isFinite(duration) && duration > 0 ? Math.max(0, duration - SEEK_END_MARGIN_SEC) : Infinity;
  const t = Math.max(0, pos + delta);
  return delta > 0 ? Math.min(t, Math.max(pos, end)) : Math.min(t, end);
}
