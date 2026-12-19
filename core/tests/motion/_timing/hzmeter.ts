// SPDX-License-Identifier: GPL-3.0-only
// Live refresh meter built on the lead's frameclock helpers (IntervalWindow + estimateHz).
import { estimateHz, IntervalWindow, type HzEstimate } from '../../../runner/frameclock';
import { MissTracker, type MissEvent } from './missed';

export const WARMUP_FRAMES = 30;
/** Intervals in the first second after mount are ignored (window-startup hitches). */
export const WARMUP_MS = 1000;
/** Cap on the cumulative interval store (keeps the 1 s estimateHz sort cheap). */
export const ALL_CAP = 30000;

export class HzMeter {
  readonly win: IntervalWindow;
  readonly miss = new MissTracker();
  private all: number[] = [];
  private warmupUntil: number;
  private startT = Number.NaN;
  private warmupMs: number;
  private _warming = true;

  constructor(windowSize = 600, warmup = WARMUP_FRAMES, warmupMs = WARMUP_MS) {
    this.win = new IntervalWindow(windowSize);
    this.warmupUntil = warmup;
    this.warmupMs = warmupMs;
  }

  /** True until both the frame and the time warm-up (>= 1000 ms since the first frame) are over. */
  get warming(): boolean { return this._warming; }

  /** Feed a frame interval. Frames before the warm-up end are discarded. */
  push(frame: number, dt: number, t?: number): MissEvent | null {
    if (t !== undefined) {
      if (Number.isNaN(this.startT)) this.startT = t;
    }
    this._warming = frame < this.warmupUntil || (t !== undefined && t - this.startT < this.warmupMs);
    if (this._warming || !(dt > 0)) return null;
    this.win.push(dt, frame);
    this.all.push(dt);
    if (this.all.length > ALL_CAP) this.all.splice(0, ALL_CAP >> 2);
    return this.miss.push(frame, dt);
  }

  /** True when a frame is past the warm-up and its interval is counted. */
  accepts(frame: number, t?: number): boolean {
    return frame >= this.warmupUntil && (t === undefined || Number.isNaN(this.startT) || t - this.startT >= this.warmupMs);
  }

  /** Estimate over the rolling window (call at <= 10 Hz: it sorts). */
  live(): HzEstimate { return this.win.estimate(); }
  /** Estimate over every kept interval since start/reset (call at <= 1 Hz). */
  cumulative(): HzEstimate { return estimateHz(this.all); }
  /** Intervals in the rolling window. */
  get samples(): number { return this.win.length; }
  /** Intervals kept for the cumulative estimate. */
  get total(): number { return this.all.length; }

  reset(frame: number, warm = 2): void {
    this.win.clear();
    this.all = [];
    this.miss.reset();
    this.warmupUntil = frame + warm;
    this.startT = -Infinity; // the time warm-up only applies right after mount
    this._warming = true;
  }
}

/** Signed percent difference of measured vs reported, or null when reported is unknown. */
export function percentDiff(measured: number, reported: number): number | null {
  if (!(reported > 0) || !(measured > 0)) return null;
  return ((measured - reported) / reported) * 100;
}

/** True when measured differs from reported by more than `tol` (default 1%). */
export function hzMismatch(measured: number, reported: number, tol = 0.01): boolean {
  if (!(reported > 0) || !(measured > 0)) return false;
  return Math.abs(measured - reported) / reported > tol;
}

export function fmtHz(hz: number): string { return hz > 0 ? hz.toFixed(2) : '---.--'; }
