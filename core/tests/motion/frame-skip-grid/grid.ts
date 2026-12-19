// SPDX-License-Identifier: GPL-3.0-only
// Pure logic for the frame-skip grid.

export const GRID_SIZES = [60, 120, 144, 240] as const;

/** The cell lit on a given rAF frame. Driven by the frame count, never by time. */
export function litCell(frame: number, n: number): number {
  return n > 0 ? ((frame % n) + n) % n : 0;
}

/** Resolve the "cells" param: a number string, or 'auto' = round(measured or reported Hz). */
export function resolveCells(param: unknown, measuredHz: number, reportedHz: number): number {
  const v = typeof param === 'string' || typeof param === 'number' ? Number(param) : NaN;
  if (Number.isFinite(v) && v >= 2) return Math.min(480, Math.round(v));
  const hz = measuredHz > 0 ? measuredHz : reportedHz > 0 ? reportedHz : 60;
  return Math.min(480, Math.max(2, Math.round(hz)));
}

export interface GridLayout { cols: number; rows: number; pitch: number; size: number; x0: number; y0: number }

/** Square cells, as large as possible inside areaW x areaH, centred. All values are whole pixels. */
export function gridLayout(n: number, areaW: number, areaH: number, left = 0, top = 0): GridLayout {
  let best = { cols: 1, rows: n, pitch: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const pitch = Math.min(Math.floor(areaW / cols), Math.floor(areaH / rows));
    if (pitch >= best.pitch) best = { cols, rows, pitch };
  }
  const gap = Math.max(1, Math.round(best.pitch * 0.08));
  const size = Math.max(1, best.pitch - gap);
  const x0 = left + Math.floor((areaW - best.cols * best.pitch + gap) / 2);
  const y0 = top + Math.floor((areaH - best.rows * best.pitch + gap) / 2);
  return { cols: best.cols, rows: best.rows, pitch: best.pitch, size, x0, y0 };
}

export function cellX(l: GridLayout, i: number): number { return l.x0 + (i % l.cols) * l.pitch; }
export function cellY(l: GridLayout, i: number): number { return l.y0 + Math.floor(i / l.cols) * l.pitch; }

/** Frame counter digits shown on screen: frame % 1000, zero padded to 3. */
export function counterText(frame: number): string {
  const v = ((frame % 1000) + 1000) % 1000;
  return v < 10 ? `00${v}` : v < 100 ? `0${v}` : String(v);
}

/** Second hand angle in radians (0 = 12 o'clock, clockwise), one revolution per second of rAF time. */
export function handAngle(tMs: number, t0Ms: number): number {
  const s = (tMs - t0Ms) / 1000;
  return (s - Math.floor(s)) * Math.PI * 2;
}

/** Cell markers that mark a detected drop for `holdMs`. Pure bookkeeping, no drawing. */
export class MarkerSet {
  private until: Float64Array;
  active = 0;
  constructor(n: number) { this.until = new Float64Array(n); }
  get size(): number { return this.until.length; }
  mark(cell: number, t: number, holdMs = 1000): void {
    if (cell < 0 || cell >= this.until.length) return;
    if (this.until[cell] === 0) this.active++;
    this.until[cell] = t + holdMs;
  }
  isMarked(cell: number, t: number): boolean { return this.until[cell] > t; }
  /** Calls onExpire(cell) for every marker that has expired by t. */
  expire(t: number, onExpire: (cell: number) => void): void {
    if (this.active === 0) return;
    for (let i = 0; i < this.until.length; i++) {
      const u = this.until[i];
      if (u > 0 && u <= t) { this.until[i] = 0; this.active--; onExpire(i); }
    }
  }
  clear(): void { this.until.fill(0); this.active = 0; }
}
