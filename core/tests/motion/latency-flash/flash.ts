// SPDX-License-Identifier: GPL-3.0-only
// Pure logic for the latency flash: rate clamp and a flash controller driven only by rAF timestamps.

/** Never faster than 2 Hz unless "rapid" is set. */
export const MIN_INTERVAL_MS = 500;
/** Hard floor even in rapid mode (10 Hz). */
export const RAPID_MIN_INTERVAL_MS = 100;
export const DEFAULT_HOLD_MS = 100;

export function minGapMs(rapid: boolean): number { return rapid ? RAPID_MIN_INTERVAL_MS : MIN_INTERVAL_MS; }

/** Clamp a requested schedule interval. Non-finite input falls back to 1000 ms. */
export function clampInterval(ms: unknown, rapid: boolean): number {
  const v = Number(ms);
  const base = Number.isFinite(v) ? v : 1000;
  return Math.min(60000, Math.max(minGapMs(rapid), base));
}

export type FlashMode = 'full' | 'corner';
export const MODES: FlashMode[] = ['full', 'corner'];
export type Corner = 'tl' | 'tr' | 'bl' | 'br';

export interface FlashOptions { intervalMs: number; holdMs: number; rapid: boolean; auto: boolean }

export interface FlashStep {
  /** The screen should be white this frame. */
  white: boolean;
  /** This is the first white frame of a new flash. */
  started: boolean;
  /** A manual trigger was dropped by the rate clamp this frame. */
  rejected: boolean;
}

export class FlashController {
  private opts: FlashOptions;
  private pending = false;
  private white = false;
  private startT = -Infinity;
  private nextDue = Number.NaN;
  /** Shared t=0 (ctx.startAtMs). Auto flashes then land on startAt + n * interval. */
  startAtMs: number | undefined = undefined;
  count = 0;
  rejectedCount = 0;

  constructor(opts: Partial<FlashOptions> = {}) {
    this.opts = { intervalMs: 1000, holdMs: DEFAULT_HOLD_MS, rapid: false, auto: false, ...opts };
    this.opts.intervalMs = clampInterval(this.opts.intervalMs, this.opts.rapid);
  }

  get options(): Readonly<FlashOptions> { return this.opts; }
  get isWhite(): boolean { return this.white; }

  setOptions(o: Partial<FlashOptions>): void {
    const next = { ...this.opts, ...o };
    next.intervalMs = clampInterval(next.intervalMs, next.rapid);
    if (next.auto && !this.opts.auto) this.nextDue = Number.NaN;
    this.opts = next;
  }

  /** Effective white hold: never longer than half the shortest allowed gap, so duty cycle stays low. */
  holdMs(): number {
    const gap = Math.max(minGapMs(this.opts.rapid), this.opts.auto ? this.opts.intervalMs : 0);
    return Math.max(10, Math.min(this.opts.holdMs, gap * 0.5));
  }

  /** First scheduled flash time: on the shared grid when a start time is set, else one interval from now. */
  private firstDue(t: number): number {
    const s = this.startAtMs;
    if (s === undefined || !Number.isFinite(s)) return t + this.opts.intervalMs;
    const half = 1; // tolerate a frame that lands a hair before the grid line
    const n = Math.max(0, Math.ceil((t - s - half) / this.opts.intervalMs));
    return s + n * this.opts.intervalMs;
  }

  /** Manual trigger (key, tap). Takes effect on the next update(). */
  request(): void { this.pending = true; }

  /** Call once per rAF frame with its timestamp. */
  update(t: number): FlashStep {
    let started = false;
    let rejected = false;
    if (this.white && t - this.startT >= this.holdMs()) this.white = false;
    const gap = minGapMs(this.opts.rapid);
    if (this.pending) {
      this.pending = false;
      if (!this.white && t - this.startT >= gap) started = true;
      else { rejected = true; this.rejectedCount++; }
    }
    if (this.opts.auto && !started) {
      if (Number.isNaN(this.nextDue)) this.nextDue = this.firstDue(t);
      else if (t >= this.nextDue && !this.white && t - this.startT >= gap) started = true;
    }
    if (started) {
      this.white = true;
      this.startT = t;
      this.count++;
      if (this.opts.auto) {
        this.nextDue = Number.isNaN(this.nextDue) ? t + this.opts.intervalMs : this.nextDue + this.opts.intervalMs;
        if (this.nextDue <= t) this.nextDue = t + this.opts.intervalMs;
      }
    }
    return { white: this.white, started, rejected };
  }
}

/** Corner patch rectangle (device px). */
export function cornerRect(corner: Corner, w: number, h: number, size: number): { x: number; y: number; w: number; h: number } {
  const s = Math.max(1, Math.min(size, w, h));
  return { x: corner === 'tl' || corner === 'bl' ? 0 : w - s, y: corner === 'tl' || corner === 'tr' ? 0 : h - s, w: s, h: s };
}
