// SPDX-License-Identifier: GPL-3.0-only
// GGXR Test Kit — shared frame timing (lead-owned). Motion tests import this; don't fork it.
// Pure stats are DOM-free and unit-tested; startFrameClock wraps requestAnimationFrame.

export interface FrameSample {
  frame: number;      // 0-based count of rAF callbacks since start
  t: number;          // rAF timestamp (ms, DOMHighResTimeStamp)
  dt: number;         // ms since previous callback (0 on the first)
}

export interface HzEstimate {
  hz: number;         // estimated refresh rate from the median interval (0 if not enough data)
  periodMs: number;   // median interval
  meanMs: number;
  jitterMs: number;   // standard deviation of intervals within ±50% of the median
  samples: number;    // intervals used
  missed: number;     // estimated dropped vsyncs: sum over intervals of round(dt/period) - 1 (only for dt > 1.5*period)
  missedEvents: { frame: number; dt: number; skipped: number }[];
}

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Estimate refresh rate and dropped frames from a list of frame intervals (ms).
 *  `frames` (optional) gives the frame index of each interval for missedEvents. */
export function estimateHz(intervals: number[], frames?: number[]): HzEstimate {
  const valid = intervals.filter((d) => d > 0 && Number.isFinite(d));
  const empty: HzEstimate = { hz: 0, periodMs: 0, meanMs: 0, jitterMs: 0, samples: 0, missed: 0, missedEvents: [] };
  if (valid.length < 3) return empty;
  const period = median(valid);
  const core = valid.filter((d) => d > period * 0.5 && d < period * 1.5);
  const mean = core.reduce((a, b) => a + b, 0) / core.length;
  const jitter = Math.sqrt(core.reduce((a, d) => a + (d - mean) ** 2, 0) / core.length);
  let missed = 0;
  const missedEvents: HzEstimate['missedEvents'] = [];
  intervals.forEach((d, i) => {
    if (d > period * 1.5) {
      const skipped = Math.round(d / period) - 1;
      missed += skipped;
      missedEvents.push({ frame: frames ? frames[i] : i, dt: d, skipped });
    }
  });
  // Use the mean of the core intervals for the Hz value (more precise than the median).
  return { hz: 1000 / mean, periodMs: period, meanMs: mean, jitterMs: jitter, samples: core.length, missed, missedEvents };
}

export interface FrameClock { stop(): void; readonly running: boolean }

/** Calls onFrame once per rAF callback. Uses the rAF timestamp, never Date.now(). */
export function startFrameClock(onFrame: (s: FrameSample) => void): FrameClock {
  let frame = 0;
  let last = -1;
  let id = 0;
  let running = true;
  const tick = (t: number) => {
    if (!running) return;
    const dt = last < 0 ? 0 : t - last;
    last = t;
    onFrame({ frame, t, dt });
    frame++;
    id = requestAnimationFrame(tick);
  };
  id = requestAnimationFrame(tick);
  return {
    stop() { running = false; cancelAnimationFrame(id); },
    get running() { return running; },
  };
}

/** Rolling window of intervals for live meters. */
export class IntervalWindow {
  private buf: number[] = [];
  private fr: number[] = [];
  constructor(private size = 600) {}
  push(dt: number, frame: number): void {
    if (dt <= 0) return;
    this.buf.push(dt); this.fr.push(frame);
    if (this.buf.length > this.size) { this.buf.shift(); this.fr.shift(); }
  }
  clear(): void { this.buf = []; this.fr = []; }
  estimate(): HzEstimate { return estimateHz(this.buf, this.fr); }
  get length(): number { return this.buf.length; }
}
