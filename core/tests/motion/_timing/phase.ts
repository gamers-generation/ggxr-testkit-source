// SPDX-License-Identifier: GPL-3.0-only
// Phase lock to a shared t=0 (ctx.startAtMs, in this window's performance.now() ms). Pure, DOM-free.
// Two devices that start together but mounted at different times compute the same value for the same wall time.

/** Seconds-free elapsed time since the shared start, never negative (content waits at its start state before t0). */
export function elapsedSince(tMs: number, startAtMs: number | undefined, fallbackT0: number): number {
  return Math.max(0, tMs - (startAtMs ?? fallbackT0));
}

/** Frame index (since startAtMs) of an rAF timestamp for a given frame period. Negative before the start. */
export function frameIndexAt(tMs: number, startAtMs: number, periodMs: number): number {
  return periodMs > 0 ? Math.round((tMs - startAtMs) / periodMs) : 0;
}

/**
 * Maps the local rAF frame counter to a shared frame index. The offset is anchored from the frame time once at the
 * first frame (reported period) and once again when the measured period is known, so a slightly wrong reported Hz does
 * not slip a frame. After that the index advances by one per rAF callback, like the unsynced tests.
 */
export class PhaseLock {
  offset = 0;
  measured = false;
  constructor(readonly startAtMs: number | undefined) {}
  get active(): boolean { return this.startAtMs !== undefined && Number.isFinite(this.startAtMs); }
  anchor(frame: number, tMs: number, periodMs: number, measured: boolean): void {
    if (!this.active) return;
    this.offset = frameIndexAt(tMs, this.startAtMs!, periodMs) - frame;
    this.measured = measured;
  }
  index(frame: number): number { return frame + this.offset; }
}
