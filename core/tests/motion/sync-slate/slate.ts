// SPDX-License-Identifier: GPL-3.0-only
// Pure timing logic for the sync slate. No DOM, no AudioContext: everything is driven by rAF timestamps (ms).

export const FLASH_FRAMES = 2;
export const BEEP_MS = 100;
export const BEEP_RAMP_MS = 2;
export const BEEP_HZ = 1000;
/** Schedule the beep this long before the flash frame so WebAudio can place it sample-accurately. */
export const BEEP_LEAD_MS = 300;
/** rAF timestamp to photons: the frame drawn in a callback reaches the screen about one frame later. */
export const PRESENT_LAG_FRAMES = 1;
export const BAR_BITS = 10;

/** Index (0-based, counted from the first frame at tFirst) of the frame that carries the flash: the first frame whose
 *  time is at or after flashAt minus half a period. */
export function flashFrameIndex(flashAtMs: number, tFirstMs: number, periodMs: number): number {
  if (!(periodMs > 0)) return 0;
  return Math.max(0, Math.ceil((flashAtMs - periodMs / 2 - tFirstMs) / periodMs - 1e-9));
}

export function dbToGain(db: number): number {
  return Math.pow(10, Math.min(0, db) / 20);
}

/** Binary bar code of a frame number: BAR_BITS booleans, most significant bit first (n is taken modulo 2^BAR_BITS). */
export function frameBits(n: number, bits = BAR_BITS): boolean[] {
  const m = 1 << bits;
  const v = ((Math.floor(n) % m) + m) % m;
  const out: boolean[] = [];
  for (let i = bits - 1; i >= 0; i--) out.push(((v >> i) & 1) === 1);
  return out;
}

/** rAF time of the frame that will carry the flash, as seen from a frame at tNow. */
export function expectedFlashFrameT(tNowMs: number, flashAtMs: number, periodMs: number): number {
  if (!(periodMs > 0)) return Math.max(tNowMs, flashAtMs);
  const k = Math.max(0, Math.ceil((flashAtMs - periodMs / 2 - tNowMs) / periodMs - 1e-9));
  return tNowMs + k * periodMs;
}

/** performance.now() ms at which the flash frame is expected to be on screen. */
export function expectedFlashPresentMs(tNowMs: number, flashAtMs: number, periodMs: number): number {
  return expectedFlashFrameT(tNowMs, flashAtMs, periodMs) + PRESENT_LAG_FRAMES * periodMs;
}

/** Time mapping sampled at one instant (AudioContext.getOutputTimestamp, or currentTime + performance.now()). */
export interface ClockMap { contextTime: number; performanceMs: number }

/** AudioContext time (s) for a performance.now() time (ms). Never earlier than `notBefore` (the context's currentTime). */
export function perfToCtxTime(perfMs: number, map: ClockMap, notBefore = -Infinity): number {
  return Math.max(notBefore, map.contextTime + (perfMs - map.performanceMs) / 1000);
}

/** Gain envelope breakpoints for the beep: [timeSec, gain]. Linear 2 ms fade in and out inside the 100 ms. */
export function beepEnvelope(startSec: number, gain: number, durMs = BEEP_MS, rampMs = BEEP_RAMP_MS): [number, number][] {
  const d = durMs / 1000, r = rampMs / 1000;
  return [[startSec, 0], [startSec + r, gain], [startSec + d - r, gain], [startSec + d, 0]];
}

export type SlatePhase = 'wait' | 'countdown' | 'flash' | 'hold' | 'done';

export interface SlateOptions {
  startAtMs?: number;
  countdownSec: number;
  holdSec: number;      // 0 = forever
  flash: boolean;
}

export interface SlateFrame {
  phase: SlatePhase;
  t0: number;
  flashAtMs: number;
  /** Number shown during the countdown (countdownSec .. 1), 0 outside it. */
  countdownNumber: number;
  /** 0..1, how far the ring has swept within the current countdown second. */
  ringFrac: number;
  /** Paint the screen white this frame. */
  white: boolean;
  /** Frames since the flash frame (0 on the flash frame), -1 before it. */
  n: number;
  /** ms since the nominal flash time. */
  ms: number;
  /** True on exactly the first flash frame (also when the flash itself is switched off). */
  flashStarted: boolean;
  /** True on exactly the frame where the flash was found to be too late and skipped. */
  missedNow: boolean;
}

/** Walks the slate one rAF frame at a time. Call frame() once per rAF callback. */
export class SlateSequencer {
  private t0 = Number.NaN;
  private flashAt = Number.NaN;
  private started = false;
  private missed = false;
  private calls = 0;
  private f0 = 0;
  private opts: SlateOptions;

  constructor(opts: SlateOptions) {
    this.opts = {
      ...opts,
      countdownSec: Math.max(0, Number.isFinite(opts.countdownSec) ? opts.countdownSec : 3),
      holdSec: Math.max(0, Number.isFinite(opts.holdSec) ? opts.holdSec : 1),
    };
  }

  get flashed(): boolean { return this.started; }
  get wasMissed(): boolean { return this.missed; }
  get flashAtMs(): number { return this.flashAt; }

  frame(t: number, periodMs: number): SlateFrame {
    if (Number.isNaN(this.t0)) {
      this.t0 = this.opts.startAtMs !== undefined && Number.isFinite(this.opts.startAtMs) ? this.opts.startAtMs : t;
      this.flashAt = this.t0 + this.opts.countdownSec * 1000;
    }
    const half = periodMs > 0 ? periodMs / 2 : 0;
    const base = {
      t0: this.t0, flashAtMs: this.flashAt, countdownNumber: 0, ringFrac: 0, white: false, n: -1,
      ms: Math.round(t - this.flashAt), flashStarted: false, missedNow: false,
    };
    const call = this.calls++;
    let missedNow = false;
    let flashStarted = false;
    if (!this.started && !this.missed && t >= this.flashAt - half) {
      if (t - this.flashAt > periodMs) { this.missed = true; missedNow = true; }
      else { this.started = true; this.f0 = call; flashStarted = true; }
    }
    if (!this.started && !this.missed) {
      if (t < this.t0) return { ...base, phase: 'wait' };
      const left = (this.flashAt - t) / 1000;
      const up = Math.ceil(left - 1e-9);
      const num = Math.max(1, Math.min(Math.ceil(this.opts.countdownSec), up));
      return { ...base, phase: 'countdown', countdownNumber: num, ringFrac: Math.min(1, Math.max(0, up - left)) };
    }
    const holdMs = this.opts.holdSec * 1000;
    const n = this.started ? call - this.f0 : Math.max(0, periodMs > 0 ? Math.round((t - this.flashAt) / periodMs) : 0);
    if (holdMs > 0 && t - this.flashAt >= holdMs && n >= FLASH_FRAMES) return { ...base, phase: 'done', n, flashStarted, missedNow };
    if (this.started && n < FLASH_FRAMES) return { ...base, phase: 'flash', white: this.opts.flash, n, flashStarted, missedNow };
    return { ...base, phase: 'hold', n, flashStarted, missedNow };
  }
}

/** True while the beep should be (or still can be) scheduled for the upcoming or current flash frame. */
export function beepDue(f: SlateFrame, tMs: number, alreadyScheduled: boolean, wasMissed: boolean, leadMs = BEEP_LEAD_MS): boolean {
  if (alreadyScheduled || wasMissed || f.missedNow) return false;
  if (f.n > 0) return false;
  return tMs >= f.flashAtMs - leadMs;
}
