// SPDX-License-Identifier: GPL-3.0-only
// Pure phase-lock math shared by video and audio tests (no DOM). t0 is ctx.startAtMs (performance.now() ms).

export const NUDGE_MAX = 0.05;       // playbackRate within 1 +/- 5%
export const SEEK_THRESHOLD_S = 1;   // drift at or above this: hard seek
export const DRIFT_CHECK_MS = 500;
export const DRIFT_LOG_MS = 10000;

/** Position (s) inside the content at `nowMs`, given start t0. Negative while t0 is still in the future. */
export function loopPosition(nowMs: number, t0Ms: number, durationSec: number, loop: boolean): number {
  const el = (nowMs - t0Ms) / 1000;
  if (el < 0) return el;
  if (!(durationSec > 0) || !Number.isFinite(durationSec)) return el;
  if (loop) return el % durationSec;
  return Math.min(el, durationSec);
}

/** Signed shortest difference actual - expected on a loop of `durationSec` (wrap-aware). */
export function wrapDrift(actualSec: number, expectedSec: number, durationSec: number, loop: boolean): number {
  let d = actualSec - expectedSec;
  if (loop && durationSec > 0 && Number.isFinite(durationSec)) {
    d = ((d % durationSec) + durationSec) % durationSec;
    if (d > durationSec / 2) d -= durationSec;
  }
  return d;
}

export type DriftAction =
  | { kind: 'none'; rate: number }
  | { kind: 'nudge'; rate: number }
  | { kind: 'seek'; rate: number };

export function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.min(1 + NUDGE_MAX, Math.max(1 - NUDGE_MAX, rate));
}

/** Rate that closes `driftSec` (positive = content ahead, so slow down) over about 2 s, clamped to +/-5%. */
export function nudgeRate(driftSec: number): number {
  return clampRate(1 - driftSec / 2);
}

/**
 * Decide what to do with the drift (actual - expected, seconds).
 * |drift| <= half frame: none (rate back to 1). Between 1 frame and 1 s: nudge. In between half and 1 frame:
 * hysteresis, keep the current nudge if one is active, else none. >= 1 s: seek.
 */
export function decideDrift(driftSec: number, frameSec: number, currentRate = 1): DriftAction {
  const a = Math.abs(driftSec);
  if (a >= SEEK_THRESHOLD_S) return { kind: 'seek', rate: 1 };
  if (a <= frameSec / 2) return { kind: 'none', rate: 1 };
  if (a > frameSec) return { kind: 'nudge', rate: nudgeRate(driftSec) };
  return currentRate !== 1 ? { kind: 'nudge', rate: nudgeRate(driftSec) } : { kind: 'none', rate: 1 };
}

/** Map a performance.now() time (ms) to AudioContext time (s). */
export function perfToAudioTime(
  targetPerfMs: number,
  ts: { contextTime?: number; performanceTime?: number } | null | undefined,
  fallback: { currentTime: number; nowPerfMs: number; outputLatencySec?: number },
): number {
  if (ts && Number.isFinite(ts.contextTime) && Number.isFinite(ts.performanceTime) && (ts.performanceTime as number) > 0) {
    return (ts.contextTime as number) + (targetPerfMs - (ts.performanceTime as number)) / 1000;
  }
  return fallback.currentTime + (targetPerfMs - fallback.nowPerfMs) / 1000 - (fallback.outputLatencySec ?? 0);
}

/**
 * Plan a looping WebAudio source: `when` (AudioContext time, never in the past) and `offset` (s into the buffer).
 * If t0 already passed, start now at the elapsed loop position.
 */
export function planAudioStart(
  ctxNow: number, ctxAtT0: number, bufferSec: number,
): { when: number; offset: number } {
  if (ctxAtT0 >= ctxNow) return { when: ctxAtT0, offset: 0 };
  const el = ctxNow - ctxAtT0;
  const offset = bufferSec > 0 ? el % bufferSec : 0;
  return { when: ctxNow, offset };
}

/** Running drift stats for the periodic 'sync-drift' log. */
export class DriftStats {
  maxAbsMs = 0;
  seeks = 0;
  add(driftSec: number): void { this.maxAbsMs = Math.max(this.maxAbsMs, Math.abs(driftSec) * 1000); }
  seek(): void { this.seeks++; }
  take(): { maxAbsMs: number; seeks: number } {
    const out = { maxAbsMs: Math.round(this.maxAbsMs * 10) / 10, seeks: this.seeks };
    this.maxAbsMs = 0; this.seeks = 0;
    return out;
  }
}

/** Media element subset the controller needs. */
export interface SyncEl {
  currentTime: number; duration: number; playbackRate: number; paused: boolean; loop: boolean;
  play(): Promise<void> | void; pause(): void;
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number; expectedDisplayTime?: number }) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
}

export interface SyncOpts {
  t0Ms: number;
  now: () => number;
  frameSec?: number;
  log?: (name: string, data: Record<string, unknown>) => void;
}

/**
 * Phase-locks one media element to t0. Call start() once the element has metadata; stop() on unmount.
 * Returns timers via setInterval so tests can drive tick() directly.
 */
export class PhaseSync {
  readonly stats = new DriftStats();
  private checkTimer: ReturnType<typeof setInterval> | null = null;
  private logTimer: ReturnType<typeof setInterval> | null = null;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private vfc = 0;
  private lastMedia: { mediaTime: number; at: number } | null = null;
  private stopped = false;
  constructor(private el: SyncEl, private o: SyncOpts) {}

  private get frame(): number { return this.o.frameSec ?? 1 / 30; }

  /** Position the element should be at now, or null if t0 is still ahead. */
  expected(): number | null {
    const p = loopPosition(this.o.now(), this.o.t0Ms, this.el.duration, this.el.loop);
    return p < 0 ? null : p;
  }

  /** Pause at 0 and begin at t0 (or join mid-stream if t0 passed). */
  start(): void {
    const el = this.el;
    const wait = this.o.t0Ms - this.o.now();
    const arm = (): void => {
      if (this.stopped) return;
      this.beginTick();
    };
    if (wait > 0) {
      try { el.pause(); el.currentTime = 0; } catch { /* not seekable yet */ }
      this.startTimer = setTimeout(() => {
        // Re-evaluate at the deadline: seek to the exact position, then play.
        const p = this.expected() ?? 0;
        try { el.currentTime = p; } catch { /* ignore */ }
        void Promise.resolve(el.play()).catch(() => {});
        arm();
      }, Math.max(0, wait));
    } else {
      const p = loopPosition(this.o.now(), this.o.t0Ms, el.duration, el.loop);
      try { el.currentTime = p; } catch { /* ignore */ }
      void Promise.resolve(el.play()).catch(() => {});
      arm();
    }
  }

  private beginTick(): void {
    this.checkTimer = setInterval(() => this.tick(), DRIFT_CHECK_MS);
    this.logTimer = setInterval(() => this.o.log?.('sync-drift', this.stats.take()), DRIFT_LOG_MS);
    this.watchFrames();
  }

  private watchFrames(): void {
    const el = this.el;
    if (!el.requestVideoFrameCallback) return;
    const cb = (_now: number, meta: { mediaTime: number }): void => {
      if (this.stopped) return;
      this.lastMedia = { mediaTime: meta.mediaTime, at: this.o.now() };
      this.vfc = el.requestVideoFrameCallback!(cb);
    };
    this.vfc = el.requestVideoFrameCallback(cb);
  }

  /** Best estimate of the current media position, using the last presented frame when it is fresh. */
  private actual(): number {
    const m = this.lastMedia;
    if (m && this.o.now() - m.at < 200 && !this.el.paused) {
      return m.mediaTime + ((this.o.now() - m.at) / 1000) * this.el.playbackRate;
    }
    return this.el.currentTime;
  }

  /** One drift check. Public for tests. */
  tick(): DriftAction | null {
    const el = this.el;
    const exp = this.expected();
    if (exp === null || el.paused || !(el.duration > 0)) return null;
    const drift = wrapDrift(this.actual(), exp, el.duration, el.loop);
    this.stats.add(drift);
    const act = decideDrift(drift, this.frame, el.playbackRate);
    if (act.kind === 'seek') {
      try { el.currentTime = exp; } catch { /* ignore */ }
      this.stats.seek();
      this.lastMedia = null;
    }
    if (el.playbackRate !== act.rate) el.playbackRate = act.rate;
    return act;
  }

  stop(): void {
    this.stopped = true;
    if (this.checkTimer) clearInterval(this.checkTimer);
    if (this.logTimer) clearInterval(this.logTimer);
    if (this.startTimer) clearTimeout(this.startTimer);
    if (this.vfc && this.el.cancelVideoFrameCallback) { try { this.el.cancelVideoFrameCallback(this.vfc); } catch { /* ignore */ } }
    this.checkTimer = this.logTimer = this.startTimer = null;
  }
}
