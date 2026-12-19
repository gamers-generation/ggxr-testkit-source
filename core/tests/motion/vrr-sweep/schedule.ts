// SPDX-License-Identifier: GPL-3.0-only
// Pure logic for the VRR sweep: step schedule, frame gate and content-rate counter.

export const BASE_STEPS = [48, 60, 72, 90, 100, 120, 144, 165, 180, 200, 240, 300, 360, 480];
export const MIN_TARGET = 48;

/** Target fps steps from 48 up to maxHz (always ends at round(maxHz)). */
export function sweepSteps(maxHz: number): number[] {
  const max = Math.max(1, Math.round(maxHz));
  if (max <= MIN_TARGET) return [max];
  const out = BASE_STEPS.filter((s) => s < max);
  out.push(max);
  return out;
}

export interface SweepPos { index: number; target: number; stepElapsedMs: number; stepRemainingMs: number; cycle: number }

/** Where the sweep is after `elapsedMs`, holding each step for holdMs. Loops forever. */
export function sweepAt(elapsedMs: number, steps: readonly number[], holdMs: number): SweepPos {
  const n = steps.length;
  const e = Math.max(0, elapsedMs);
  const total = Math.floor(e / holdMs);
  const index = total % n;
  const stepElapsedMs = e - total * holdMs;
  return { index, target: steps[index], stepElapsedMs, stepRemainingMs: holdMs - stepElapsedMs, cycle: Math.floor(total / n) };
}

/**
 * Timestamp gate: lets one rAF frame through per 1000/target ms. Frames are accepted when they are within
 * half a refresh of the due time. Targets at or above the display rate pass every frame.
 */
export class FrameGate {
  private due = Number.NaN;
  reset(): void { this.due = Number.NaN; }
  accept(tMs: number, targetFps: number, periodMs: number): boolean {
    if (!(targetFps > 0)) return false;
    const iv = 1000 / targetFps;
    const half = periodMs * 0.5;
    if (Number.isNaN(this.due)) this.due = tMs;
    if (tMs + half < this.due) return false;
    this.due += iv;
    // Fell behind by more than a refresh (target above display rate, or a stall): resync.
    if (this.due < tMs - half) this.due = tMs + iv;
    return true;
  }
}

/** Counts accepted frames over the last `windowMs` of rAF time. */
export class RateCounter {
  private ts: Float64Array;
  private head = 0;
  private n = 0;
  constructor(private windowMs = 1000, cap = 2048) { this.ts = new Float64Array(cap); }
  add(tMs: number): void {
    this.ts[this.head] = tMs;
    this.head = (this.head + 1) % this.ts.length;
    if (this.n < this.ts.length) this.n++;
  }
  reset(): void { this.head = 0; this.n = 0; }
  /** Frames per second over the window ending at nowMs; 0 until at least 3 samples are in the window. */
  rate(nowMs: number): number {
    const cap = this.ts.length;
    let count = 0;
    let oldest = Infinity;
    let newest = -Infinity;
    for (let i = 0; i < this.n; i++) {
      const t = this.ts[(this.head - 1 - i + cap * 2) % cap];
      if (t < nowMs - this.windowMs) break;
      count++;
      if (t < oldest) oldest = t;
      if (t > newest) newest = t;
    }
    if (count < 3 || newest <= oldest) return 0;
    return ((count - 1) * 1000) / (newest - oldest);
  }
}

/** Ship x position (device px) for rAF time t: constant speed, wrapped across the width + ship length. */
export function shipX(tMs: number, speedPxPerSec: number, w: number, shipLen: number): number {
  const span = w + shipLen * 2;
  const x = ((tMs / 1000) * speedPxPerSec) % span;
  return Math.round(x) - shipLen;
}
