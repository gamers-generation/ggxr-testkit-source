// SPDX-License-Identifier: GPL-3.0-only
// Missed-frame detector shared by the motion timing tests. Pure and DOM-free.
// Rule (same as estimateHz): an interval longer than 1.5x the running median period is a miss,
// and skipped = round(dt / period) - 1.
import { median } from '../../../runner/frameclock';

export interface MissEvent { frame: number; dt: number; skipped: number }

export class MissTracker {
  private ring: Float64Array;
  private n = 0;
  private head = 0;
  private since = 0;
  private _period = 0;
  /** Total skipped vsyncs since construction / reset. */
  total = 0;
  /** Number of miss events since construction / reset. */
  events = 0;

  constructor(private win = 120, private recompute = 30, private minSamples = 8) {
    this.ring = new Float64Array(win);
  }

  /** Current running median interval (ms), 0 until enough samples. */
  get period(): number { return this._period; }

  reset(): void {
    this.n = 0; this.head = 0; this.since = 0; this._period = 0;
    this.total = 0; this.events = 0;
  }

  /** Feed one interval. Returns an event when it is a missed-frame interval. */
  push(frame: number, dt: number): MissEvent | null {
    if (!(dt > 0) || !Number.isFinite(dt)) return null;
    this.ring[this.head] = dt;
    this.head = (this.head + 1) % this.win;
    if (this.n < this.win) this.n++;
    this.since++;
    if (this._period === 0 ? this.n >= this.minSamples : this.since >= this.recompute) {
      this._period = median(Array.from(this.ring.subarray(0, this.n)));
      this.since = 0;
    }
    if (this._period > 0 && dt > 1.5 * this._period) {
      const skipped = Math.max(1, Math.round(dt / this._period) - 1);
      this.total += skipped;
      this.events++;
      return { frame, dt, skipped };
    }
    return null;
  }
}
