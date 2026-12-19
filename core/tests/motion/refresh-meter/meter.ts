// SPDX-License-Identifier: GPL-3.0-only
// Pure logic for the refresh meter: readout formatting and the scrolling interval graph.
import { fmtHz, hzMismatch, percentDiff } from '../_timing/hzmeter';

export type MeterView = 'live' | 'cumulative';
export const VIEWS: MeterView[] = ['live', 'cumulative'];

/** Fixed-size ring of the most recent frame intervals (ms) for the bar graph. */
export class IntervalRing {
  private buf: Float32Array;
  private head = 0;
  private n = 0;
  constructor(readonly size: number) { this.buf = new Float32Array(Math.max(1, size)); }
  push(dt: number): void {
    this.buf[this.head] = dt;
    this.head = (this.head + 1) % this.buf.length;
    if (this.n < this.buf.length) this.n++;
  }
  clear(): void { this.head = 0; this.n = 0; }
  get length(): number { return this.n; }
  /** i = 0 is the oldest kept sample, length-1 the newest. */
  at(i: number): number {
    const start = (this.head - this.n + this.buf.length * 2) % this.buf.length;
    return this.buf[(start + i) % this.buf.length];
  }
}

/** Bar height in [0,1] for an interval. Scale: full height = 2x the period. */
export function barFraction(dt: number, periodMs: number): number {
  if (!(periodMs > 0)) return 0;
  return Math.min(1, Math.max(0, dt / (2 * periodMs)));
}

/** 0 = on time, 1 = off by more than 25%, 2 = a missed frame (> 1.5x). Used to pick the bar colour. */
export function barClass(dt: number, periodMs: number): 0 | 1 | 2 {
  if (!(periodMs > 0)) return 0;
  if (dt > periodMs * 1.5) return 2;
  if (dt > periodMs * 1.25 || dt < periodMs * 0.75) return 1;
  return 0;
}

export interface ReadoutInput {
  hz: number; periodMs: number; jitterMs: number; samples: number;
  missed: number; reportedHz: number; edidHz: number | null;
}
export interface Readout {
  hz: string; period: string; jitter: string; missed: string; samples: string;
  reported: string; edid: string; diff: string; warning: string;
}

export function formatReadout(r: ReadoutInput): Readout {
  const d = percentDiff(r.hz, r.reportedHz);
  const warn = hzMismatch(r.hz, r.reportedHz);
  return {
    hz: fmtHz(r.hz),
    period: r.periodMs > 0 ? `${r.periodMs.toFixed(3)} ms` : '--',
    jitter: r.hz > 0 ? `${r.jitterMs.toFixed(3)} ms` : '--',
    missed: String(r.missed),
    samples: String(r.samples),
    reported: r.reportedHz > 0 ? `${r.reportedHz.toFixed(2)} Hz` : 'unknown',
    edid: r.edidHz && r.edidHz > 0 ? `${r.edidHz.toFixed(2)} Hz` : 'n/a',
    diff: d === null ? 'n/a' : `${d >= 0 ? '+' : ''}${d.toFixed(2)} %`,
    warning: warn
      ? `WARNING: measured ${r.hz.toFixed(2)} Hz differs from reported ${r.reportedHz.toFixed(2)} Hz by ${Math.abs(d ?? 0).toFixed(1)} %`
      : '',
  };
}
