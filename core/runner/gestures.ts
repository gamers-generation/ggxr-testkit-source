// SPDX-License-Identifier: GPL-3.0-only
// Pure gesture recogniser (no DOM). Feed it pointer events with timestamps (ms) and call tick(now) periodically
// while any pointer is down (needed for long-press and two-finger-hold, which fire while held).
import type { Gesture } from '../types';

/** Gestures plus the special two-finger long-press that closes the test. */
export type RecognizedGesture = Gesture | 'two-finger-hold';

export interface GestureOptions {
  /** Shorter side of the surface in CSS px (swipe threshold is min(60, 8% of this)). */
  shortSide: () => number;
  swipeMinPx?: number;        // 60
  swipeMinFraction?: number;  // 0.08
  swipeMaxMs?: number;        // 600
  swipeAxisRatio?: number;    // 1.5
  tapMaxPx?: number;          // 10
  tapMaxMs?: number;          // 300
  longPressMs?: number;       // 700
  twoFingerMs?: number;       // 800
  twoFingerMovePx?: number;   // 20 ("little movement")
}

interface Track { x0: number; y0: number; x: number; y: number; t0: number; maxDist: number }

export class GestureRecognizer {
  private readonly o: Required<GestureOptions>;
  private readonly pts = new Map<number, Track>();
  /** A second finger touched during this gesture: single-pointer gestures are void until all pointers lift. */
  private multi = false;
  private firedSingle = false;
  private twoStart = 0;
  private twoFired = false;

  constructor(opts: GestureOptions, private readonly emit: (g: RecognizedGesture) => void) {
    this.o = {
      swipeMinPx: 60, swipeMinFraction: 0.08, swipeMaxMs: 600, swipeAxisRatio: 1.5, tapMaxPx: 10, tapMaxMs: 300,
      longPressMs: 700, twoFingerMs: 800, twoFingerMovePx: 20, ...opts,
    };
  }

  get active(): boolean { return this.pts.size > 0; }

  pointerDown(id: number, x: number, y: number, t: number): void {
    if (this.pts.size === 0) { this.multi = false; this.firedSingle = false; this.twoFired = false; }
    this.pts.set(id, { x0: x, y0: y, x, y, t0: t, maxDist: 0 });
    if (this.pts.size >= 2) {
      if (this.pts.size === 2) this.twoStart = t;
      this.multi = true;
    }
  }

  pointerMove(id: number, x: number, y: number): void {
    const p = this.pts.get(id);
    if (!p) return;
    p.x = x; p.y = y;
    p.maxDist = Math.max(p.maxDist, Math.hypot(x - p.x0, y - p.y0));
  }

  pointerUp(id: number, x: number, y: number, t: number): void {
    const p = this.pts.get(id);
    if (!p) return;
    this.pointerMove(id, x, y);
    this.pts.delete(id);
    if (this.multi || this.firedSingle) return;

    const dx = x - p.x0, dy = y - p.y0;
    const dt = t - p.t0;
    const ax = Math.abs(dx), ay = Math.abs(dy);
    const threshold = Math.min(this.o.swipeMinPx, this.o.swipeMinFraction * this.o.shortSide());
    const major = Math.max(ax, ay), minor = Math.min(ax, ay);
    if (major >= threshold && dt <= this.o.swipeMaxMs && (minor === 0 || major / minor >= this.o.swipeAxisRatio)) {
      if (ax >= ay) this.emit(dx < 0 ? 'swipe-left' : 'swipe-right');
      else this.emit(dy < 0 ? 'swipe-up' : 'swipe-down');
      return;
    }
    if (p.maxDist < this.o.tapMaxPx && dt < this.o.tapMaxMs) this.emit('tap');
  }

  pointerCancel(id: number): void {
    this.pts.delete(id);
    if (this.pts.size === 0) { this.multi = false; this.firedSingle = false; }
  }

  /** Call regularly (e.g. every 50 ms) while `active`. Fires long-press and two-finger-hold once per touch. */
  tick(now: number): void {
    if (this.pts.size === 1 && !this.multi && !this.firedSingle) {
      const p = [...this.pts.values()][0];
      if (now - p.t0 >= this.o.longPressMs && p.maxDist < this.o.tapMaxPx) {
        this.firedSingle = true;
        this.emit('long-press');
      }
    } else if (this.pts.size === 2 && !this.twoFired) {
      const moved = [...this.pts.values()].every((p) => p.maxDist < this.o.twoFingerMovePx);
      if (now - this.twoStart >= this.o.twoFingerMs && moved) {
        this.twoFired = true;
        this.emit('two-finger-hold');
      }
    }
  }

  reset(): void { this.pts.clear(); this.multi = false; this.firedSingle = false; this.twoFired = false; }
}

/** Key synthesised when a module has `key` but no handling for the gesture. */
export function gestureToKey(g: Gesture): { key: string; code: string } | null {
  switch (g) {
    case 'swipe-left': return { key: 'ArrowRight', code: 'ArrowRight' };
    case 'swipe-right': return { key: 'ArrowLeft', code: 'ArrowLeft' };
    case 'swipe-up': return { key: 'ArrowUp', code: 'ArrowUp' };
    case 'swipe-down': return { key: 'ArrowDown', code: 'ArrowDown' };
    case 'tap': return { key: ' ', code: 'Space' };
    default: return null;
  }
}
