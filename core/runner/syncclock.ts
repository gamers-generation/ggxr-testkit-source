// SPDX-License-Identifier: GPL-3.0-only
// Clock sync (P4): a per-machine wall clock and an NTP-style offset estimate. Pure, no DOM/Node imports, so it runs in
// main, renderers and browsers.
import type { ClockEstimate } from '../types';

/** Per-machine wall clock in ms: performance.timeOrigin + performance.now(). Same formula in main, renderers and browsers. */
export function wallMs(): number {
  return performance.timeOrigin + performance.now();
}

/** One ping exchange. t0/t3 are on the asking side's clock, t1/t2 on the answering side's clock. */
export interface ClockSample { t0: number; t1: number; t2: number; t3: number }

/** offset = answerer - asker (add it to the asker's clock to get the answerer's clock). */
export function sampleOffset(s: ClockSample): number { return ((s.t1 - s.t0) + (s.t2 - s.t3)) / 2; }
/** Round trip without the answerer's processing time. */
export function sampleRtt(s: ClockSample): number { return (s.t3 - s.t0) - (s.t2 - s.t1); }

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Estimate from ping samples: keep the lowest-RTT quarter (at least 3 samples when available), offset = median of the
 * kept offsets. rttMs = median RTT of the kept samples, spreadMs = max - min of the kept offsets.
 * Returns null without usable samples (negative RTTs, i.e. broken clocks, are dropped).
 */
export function estimateClock(samples: readonly ClockSample[], keepFraction = 0.25): ClockEstimate | null {
  const ok = samples
    .map((s) => ({ off: sampleOffset(s), rtt: sampleRtt(s) }))
    .filter((x) => Number.isFinite(x.off) && Number.isFinite(x.rtt) && x.rtt >= -0.5);
  if (ok.length === 0) return null;
  ok.sort((a, b) => a.rtt - b.rtt);
  const keep = ok.slice(0, Math.min(ok.length, Math.max(3, Math.ceil(ok.length * keepFraction))));
  const offs = keep.map((k) => k.off);
  return {
    offsetMs: median(offs),
    rttMs: median(keep.map((k) => Math.max(0, k.rtt))),
    samples: samples.length,
    spreadMs: Math.max(...offs) - Math.min(...offs),
  };
}

/**
 * Refinement used by ClockSyncer on a pool of the last two bursts (up to 40 samples): the lowest delay seen in EACH direction.
 * (t1 - t0) = out + offset and (t3 - t2) = back - offset, so offset = (min(t1 - t0) - min(t3 - t2)) / 2 when the minimum
 * one-way delays match. With independent jitter this converges faster than pairing samples by RTT (simulated at 0..20 ms
 * one-way jitter: p95 error 1.4 ms with 20 samples, 0.7 ms with 40, against 3.5 ms for the median of the best quarter of
 * 20). rttMs and spreadMs still come from estimateClock. Fewer than 8 samples: the plain estimate.
 */
export function estimateClockMinDelay(samples: readonly ClockSample[]): ClockEstimate | null {
  const base = estimateClock(samples);
  if (!base || samples.length < 8) return base;
  let minA = Infinity;
  let minB = Infinity;
  for (const s of samples) {
    if (Number.isFinite(s.t1 - s.t0)) minA = Math.min(minA, s.t1 - s.t0);
    if (Number.isFinite(s.t3 - s.t2)) minB = Math.min(minB, s.t3 - s.t2);
  }
  if (!Number.isFinite(minA) || !Number.isFinite(minB)) return base;
  return { ...base, offsetMs: (minA - minB) / 2 };
}

/** Host clock -> local clock. */
export const hostToLocal = (hostMs: number, offsetMs: number): number => hostMs - offsetMs;
/** Local clock -> host clock. */
export const localToHost = (localMs: number, offsetMs: number): number => localMs + offsetMs;

/** Accumulates the samples of ping bursts (the current and the previous burst form the pool) and keeps the latest estimate. */
export class ClockTracker {
  private burst: ClockSample[] = [];
  private prev: ClockSample[] = [];
  est: ClockEstimate | null = null;
  constructor(private readonly burstSize = 20) {}
  startBurst(): void { this.prev = this.burst.length >= this.burstSize / 2 ? this.burst : this.prev; this.burst = []; }
  add(s: ClockSample): ClockEstimate | null {
    this.burst.push(s);
    // Early estimate after 4 samples so a start right after connecting is not blind; refined as the burst fills.
    if (this.burst.length >= 4) this.est = estimateClockMinDelay([...this.prev, ...this.burst]);
    return this.est;
  }
  get burstDone(): boolean { return this.burst.length >= this.burstSize; }
}

export const SYNC_BURST = 40;
export const SYNC_SPACING_MS = 50;
export const SYNC_INTERVAL_MS = 10_000;

export interface ClockSyncerOpts {
  wall: () => number;
  /** Send a ping carrying t0 (the asker's wall clock). */
  ping: (t0: number) => void;
  /** Called after the first 4 samples of a burst and again when a burst completes (done = true). */
  onEstimate: (e: ClockEstimate, done: boolean) => void;
  burst?: number;
  spacingMs?: number;
  intervalMs?: number;
}

/** Runs ping bursts (40 samples, 50 ms apart = 2 s) every 10 s and keeps the estimate of (host clock - local clock). */
export class ClockSyncer {
  private tracker: ClockTracker;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sent = 0;
  private running = false;
  private early = false;
  est: ClockEstimate | null = null;

  constructor(private readonly o: ClockSyncerOpts) { this.tracker = new ClockTracker(o.burst ?? SYNC_BURST); }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.beginBurst();
  }

  stop(): void { this.running = false; clearTimeout(this.timer); }

  private beginBurst(): void {
    if (!this.running) return;
    this.tracker.startBurst();
    this.sent = 0;
    this.early = false;
    this.pingNext();
  }

  private pingNext(): void {
    if (!this.running) return;
    const n = this.o.burst ?? SYNC_BURST;
    this.o.ping(this.o.wall());
    this.sent++;
    // After the last ping, the next burst is scheduled even if a pong was lost.
    this.timer = this.sent < n
      ? setTimeout(() => this.pingNext(), this.o.spacingMs ?? SYNC_SPACING_MS)
      : setTimeout(() => this.beginBurst(), this.o.intervalMs ?? SYNC_INTERVAL_MS);
  }

  /** Feed a pong. t3 is taken now. */
  onPong(t0: number, t1: number, t2: number): void {
    if (!this.running) return;
    const t3 = this.o.wall();
    const e = this.tracker.add({ t0, t1, t2, t3 });
    if (!e) return;
    this.est = e;
    if (this.tracker.burstDone) {
      this.o.onEstimate(e, true);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.beginBurst(), this.o.intervalMs ?? SYNC_INTERVAL_MS);
    } else if (!this.early) {
      this.early = true;
      this.o.onEstimate(e, false);
    }
  }
}
