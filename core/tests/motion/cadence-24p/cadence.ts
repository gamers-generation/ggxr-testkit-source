// SPDX-License-Identifier: GPL-3.0-only
// Pure logic for the content-cadence (judder) test.

export const FPS_OPTIONS = [24000 / 1001, 24, 25] as const;

export function parseFps(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 24;
  if (Math.abs(n - 23.976) < 0.01) return 24000 / 1001;
  return Math.min(120, Math.max(1, n));
}

export interface CadencePattern {
  /** Refreshes each content frame is held for, one full repeat of the cycle. */
  counts: number[];
  /** e.g. "3:2" */
  text: string;
  /** false when no short repeating cycle exists (irregular cadence). */
  exact: boolean;
}

/**
 * Expected repeat pattern of content at `fps` on a display refreshing at `hz`.
 * Content frame k is shown from refresh ceil(k*hz/fps); counts are the differences.
 * 60 Hz / 24 fps gives 3:2, 120 / 24 gives 5:5, 144 / 24 gives 6:6, 50 / 25 gives 2:2.
 * Measured Hz is slightly noisy, so a small relative tolerance is allowed when looking for the cycle.
 */
export function cadencePattern(hz: number, fps: number): CadencePattern {
  if (!(hz > 0) || !(fps > 0)) return { counts: [], text: '--', exact: false };
  const r = hz / fps;
  for (let m = 1; m <= 12; m++) {
    const n = Math.round(m * r);
    if (n < m) continue; // cannot show a frame for less than one refresh
    if (Math.abs(m * r - n) <= 0.001 * n + 0.004) {
      const counts: number[] = [];
      for (let k = 0; k < m; k++) counts.push(Math.floor(((k + 1) * n + m - 1) / m) - Math.floor((k * n + m - 1) / m));
      if (counts.length === 1) counts.push(counts[0]);
      return { counts, text: counts.join(':'), exact: true };
    }
  }
  const counts: number[] = [];
  for (let k = 0; k < 24; k++) counts.push(Math.ceil((k + 1) * r - 1e-9) - Math.ceil(k * r - 1e-9));
  return { counts, text: `${counts.join(':')} (irregular)`, exact: false };
}

/**
 * Content frame index for an rAF timestamp. The boundary is shifted by half a refresh period so the
 * content boundaries sit between vsyncs; otherwise timestamp jitter would flip 5:5 into 4:6.
 */
export function contentIndex(tMs: number, t0Ms: number, fps: number, periodMs: number): number {
  const e = tMs - t0Ms + periodMs * 0.5;
  return e <= 0 ? 0 : Math.floor((e * fps) / 1000);
}

/** Whole device pixels the pan advances per content frame (>= 1). */
export function stepPx(speedCssPxPerSec: number, fps: number, dpr: number): number {
  return Math.max(1, Math.round((speedCssPxPerSec * dpr) / fps));
}

/** Pan offset in device pixels for a content frame, wrapped to the tile width. */
export function panOffset(index: number, step: number, tileW: number): number {
  return tileW > 0 ? (index * step) % tileW : 0;
}

/** Alternating white/black stripe widths (device px) that fill exactly `tileW`: a fine-to-coarse chirp.
 *  Returns white stripes as [x0, x1) pairs flattened. The tile starts white and ends black so it tiles cleanly. */
export function tileStripes(tileW: number, dpr: number): number[] {
  const seq = [1, 1, 2, 2, 3, 3, 4, 4, 6, 6, 8, 8, 12, 12, 8, 8, 6, 6, 4, 4, 3, 3, 2, 2, 1, 1, 1, 3, 1, 5, 1, 7];
  const out: number[] = [];
  let x = 0;
  let i = 0;
  while (x < tileW) {
    const wd = Math.max(1, Math.round(seq[i % seq.length] * dpr));
    const end = Math.min(tileW, x + wd);
    if (i % 2 === 0) out.push(x, end); // white stripes on even steps
    x = end;
    i++;
  }
  // Make sure the tile ends black so the seam is not a double-wide white bar.
  if (out.length >= 2 && out[out.length - 1] === tileW) {
    const s = out[out.length - 2];
    if (tileW - s > 1) out[out.length - 1] = tileW - 1;
    else out.length -= 2;
  }
  return out;
}

/** Records how many refreshes each content frame was shown for, from the content index per rAF frame. */
export class RunTracker {
  private runs = new Int32Array(16);
  private n = 0;
  private head = 0;
  private last = -1;
  private count = 0;
  private started = false;

  feed(index: number): void {
    if (this.last < 0) { this.last = index; this.count = 1; return; }
    if (index === this.last) { this.count++; return; }
    // The first run is partial (we joined mid-frame), so only count it after a full run.
    if (this.started) this.pushRun(this.count);
    this.started = true;
    // If more than one content frame passed (index jumped), the skipped ones were shown for 0 refreshes.
    for (let k = this.last + 1; k < index; k++) this.pushRun(0);
    this.last = index;
    this.count = 1;
  }

  private pushRun(c: number): void {
    this.runs[this.head] = c;
    this.head = (this.head + 1) % this.runs.length;
    if (this.n < this.runs.length) this.n++;
  }

  reset(): void { this.n = 0; this.head = 0; this.last = -1; this.count = 0; this.started = false; }
  get length(): number { return this.n; }

  /** Most recent `k` runs, oldest first. */
  recent(k: number): number[] {
    const m = Math.min(k, this.n);
    const out: number[] = [];
    for (let i = m; i > 0; i--) out.push(this.runs[(this.head - i + this.runs.length * 2) % this.runs.length]);
    return out;
  }
}

/** Text of the observed runs, e.g. "3:2:3:2". */
export function observedText(runs: number[]): string { return runs.length ? runs.join(':') : '--'; }
