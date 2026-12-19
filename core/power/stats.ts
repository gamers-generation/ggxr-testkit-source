// SPDX-License-Identifier: GPL-3.0-only
// Estimated power: averages and their uncertainty. Pure.
//
// Battery gauges often repeat one reading for many seconds. A run of identical readings is ONE update here, however many
// times it was read, so polling faster never makes a result look more certain.

export interface Sample {
  /** ms */
  t: number;
  w: number;
  /** Raw sensor value; the same key twice in a row is a repeated reading. */
  key: string;
}

export interface Summary {
  mean: number;
  /** Uncertainty of the mean in W (about 95 %), never below the sensor margin. */
  plusMinus: number;
  /** Separate gauge updates (repeats removed). */
  updates: number;
  seconds: number;
}

/** Smallest uncertainty a sensor is trusted with: an absolute part and a share of the reading. */
export interface Margin { abs: number; rel: number }
export const BATTERY_MARGIN: Margin = { abs: 0.1, rel: 0.01 };
export const GPU_MARGIN: Margin = { abs: 1, rel: 0.05 };

/** Fewer separate updates than this in a step give no battery number. */
export const MIN_UPDATES = 4;

const T95 = [12.71, 4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23];
/** Two-sided 95 % Student t factor (rounded up between the table's steps). */
export const t95 = (df: number): number => (df < 1 ? T95[0] : df <= 10 ? T95[Math.floor(df) - 1] : df <= 15 ? 2.2 : df <= 30 ? 2.13 : 2.04);

const avg = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / v.length;

export function summarise(samples: readonly Sample[], margin: Margin): Summary | null {
  if (samples.length === 0) return null;
  const mean = avg(samples.map((s) => s.w));
  const holds: { sum: number; n: number; key: string }[] = [];
  for (const s of samples) {
    const last = holds[holds.length - 1];
    if (last && last.key === s.key) { last.sum += s.w; last.n++; } else holds.push({ sum: s.w, n: 1, key: s.key });
  }
  const total = samples.length;
  // Updates are weighted by how long they were held, so the effective count drops when one reading fills most of the window.
  const nEff = (total * total) / holds.reduce((a, h) => a + h.n * h.n, 0);
  let random = 0;
  if (holds.length >= 2 && nEff > 1) {
    const variance = (holds.reduce((a, h) => a + h.n * (h.sum / h.n - mean) ** 2, 0) / total) * (nEff / (nEff - 1));
    random = t95(nEff - 1) * Math.sqrt(variance / nEff);
  }
  // A slow drift (warming up, a background task) is not random noise: half the change between the halves counts too.
  const half = Math.floor(total / 2);
  const drift = half > 0 ? Math.abs(avg(samples.slice(total - half).map((s) => s.w)) - avg(samples.slice(0, half).map((s) => s.w))) / 2 : 0;
  return {
    mean,
    plusMinus: Math.max(random, drift, margin.abs, margin.rel * mean),
    updates: holds.length,
    seconds: Math.round((samples[total - 1].t - samples[0].t) / 1000),
  };
}

export type DiffOutcome = 'value' | 'too-small' | 'negative';
export interface Difference { watts: number; plusMinus: number; outcome: DiffOutcome }

/** b minus a. Inside the combined uncertainty it is noise; below it the conditions changed between the steps. */
export function difference(a: { mean: number; plusMinus: number }, b: { mean: number; plusMinus: number }): Difference {
  const watts = b.mean - a.mean;
  const plusMinus = Math.hypot(a.plusMinus, b.plusMinus);
  return { watts, plusMinus, outcome: Math.abs(watts) <= plusMinus ? 'too-small' : watts < 0 ? 'negative' : 'value' };
}
