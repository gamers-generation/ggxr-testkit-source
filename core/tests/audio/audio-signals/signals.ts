// SPDX-License-Identifier: GPL-3.0-only
// Pure signal generators for audio-signals (no WebAudio, no DOM): exact sample maths, unit tested.
import { dbToLin, peak, rms } from '../_shared/levels';

export const FS = 48000;
export const DEFAULT_LEVEL_DB = -20;
/** Highest allowed level: -6 dBFS RMS keeps a full-scale sine at <= 0 dBFS peak. */
export const MAX_LEVEL_DB = -6;
export const MIN_LEVEL_DB = -60;
export const PEAK_CEILING = 0.999;

export const clampLevelDb = (db: number): number =>
  Number.isFinite(db) ? Math.min(MAX_LEVEL_DB, Math.max(MIN_LEVEL_DB, db)) : DEFAULT_LEVEL_DB;

/** Seeded PRNG (mulberry32), returns floats in [0,1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Uncalibrated pink noise (Paul Kellet's filter on seeded uniform white noise). */
export function pinkNoise(n: number, seed = 1): Float32Array {
  const rnd = mulberry32(seed);
  const out = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  const total = n + 4800; // warm-up discarded
  for (let i = 0; i < total; i++) {
    const w = rnd() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    const p = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    if (i >= 4800) out[i - 4800] = p;
  }
  return out;
}

export interface Calibrated { samples: Float32Array; rmsDb: number; peak: number; limited: boolean }

/** Scale so RMS equals `levelDb` exactly. If that would exceed the peak ceiling, scale to the ceiling instead (limited=true). */
export function calibrate(x: Float32Array, levelDb: number): Calibrated {
  const target = dbToLin(clampLevelDb(levelDb));
  const r = rms(x) || 1;
  let g = target / r;
  const p = peak(x) * g;
  let limited = false;
  if (p > PEAK_CEILING) { g *= PEAK_CEILING / p; limited = true; }
  for (let i = 0; i < x.length; i++) x[i] *= g;
  return { samples: x, rmsDb: 20 * Math.log10(rms(x)), peak: peak(x), limited };
}

/**
 * Seamless looping pink noise of exact RMS: generates seconds+fade samples and crossfades the tail
 * (equal power) into the head so the loop point is continuous, then calibrates the RMS exactly.
 */
export function makePinkLoop(fs: number, seconds: number, levelDb: number, seed = 1): Calibrated {
  const L = Math.round(fs * seconds);
  const F = Math.min(Math.round(fs * 0.1), L >> 1);
  const raw = pinkNoise(L + F, seed);
  const out = new Float32Array(L);
  for (let i = 0; i < L; i++) {
    if (i < F) {
      const th = (Math.PI / 2) * (i / F);
      out[i] = raw[i] * Math.sin(th) + raw[L + i] * Math.cos(th);
    } else out[i] = raw[i];
  }
  return calibrate(out, levelDb);
}

// ------------------------------------------------------------------ sweeps
/** Instantaneous frequency of an exponential (log) sweep at time t. */
export function logSweepFreq(t: number, T: number, f0: number, f1: number): number {
  const u = Math.min(1, Math.max(0, t / T));
  return f0 * Math.pow(f1 / f0, u);
}

/** Phase (radians) of the exponential sweep: 2*pi*f0*T/ln(r) * (r^(t/T) - 1). */
export function logSweepPhase(t: number, T: number, f0: number, f1: number): number {
  const r = f1 / f0;
  return (2 * Math.PI * f0 * T / Math.log(r)) * (Math.pow(r, t / T) - 1);
}

/** Sine amplitude whose RMS is `levelDb` (capped at the peak ceiling). */
export const sineAmp = (levelDb: number): number => Math.min(PEAK_CEILING, dbToLin(clampLevelDb(levelDb)) * Math.SQRT2);

/** Log sweep f0..f1 over T seconds, 20 ms raised-cosine edges, followed by `gapSec` of silence (for looping). */
export function makeSweep(fs: number, T: number, f0: number, f1: number, levelDb: number, gapSec = 1): Float32Array {
  const n = Math.round(fs * T);
  const out = new Float32Array(n + Math.round(fs * gapSec));
  const A = sineAmp(levelDb);
  const e = Math.round(fs * 0.02);
  for (let i = 0; i < n; i++) {
    let env = 1;
    if (i < e) env = 0.5 - 0.5 * Math.cos((Math.PI * i) / e);
    else if (n - 1 - i < e) env = 0.5 - 0.5 * Math.cos((Math.PI * (n - 1 - i)) / e);
    out[i] = A * env * Math.sin(logSweepPhase(i / fs, T, f0, f1));
  }
  return out;
}

// ------------------------------------------------------------- channel ID
export type Chan = 'L' | 'R' | 'C';
export type ChanLabel = 'LEFT' | 'RIGHT' | 'BOTH';
export const CHANNEL_ORDER: Chan[] = ['L', 'R', 'C'];
export const CHANNEL_SEG_SEC = 3;
export const CHANNEL_LOOP_SEC = CHANNEL_SEG_SEC * CHANNEL_ORDER.length;
export const CHANNEL_LABEL: Record<Chan, ChanLabel> = { L: 'LEFT', R: 'RIGHT', C: 'BOTH' };
/** Equal-power split for the centre/both segment, so "BOTH" is not 3-6 dB louder than one side. */
export const CENTER_GAIN = Math.SQRT1_2;
export const BURST_HZ = 1000;
export const BURST_SEC = 0.3;
export const BURST_STARTS = [0, 0.6, 1.2];
export const CLICK_STARTS = [2.0, 2.5];

export function channelAt(t: number): { channel: Chan; label: ChanLabel; seg: number; tInSeg: number } {
  const tt = ((t % CHANNEL_LOOP_SEC) + CHANNEL_LOOP_SEC) % CHANNEL_LOOP_SEC;
  const seg = Math.min(CHANNEL_ORDER.length - 1, Math.floor(tt / CHANNEL_SEG_SEC));
  const channel = CHANNEL_ORDER[seg];
  return { channel, label: CHANNEL_LABEL[channel], seg, tInSeg: tt - seg * CHANNEL_SEG_SEC };
}

/** Number of tone bursts per channel in a segment: L=1, R=2, C=3 (countable by ear even on a mono recording). */
export const burstCount = (c: Chan): number => CHANNEL_ORDER.indexOf(c) + 1;

/** One segment (mono) of burst tones then clicks, tone RMS = levelDb. */
export function renderSegment(fs: number, c: Chan, levelDb: number): Float32Array {
  const out = new Float32Array(Math.round(fs * CHANNEL_SEG_SEC));
  const A = sineAmp(levelDb);
  const edge = Math.round(fs * 0.01);
  const bn = Math.round(fs * BURST_SEC);
  for (let k = 0; k < burstCount(c); k++) {
    const s0 = Math.round(fs * BURST_STARTS[k]);
    for (let i = 0; i < bn; i++) {
      let env = 1;
      if (i < edge) env = 0.5 - 0.5 * Math.cos((Math.PI * i) / edge);
      else if (bn - 1 - i < edge) env = 0.5 - 0.5 * Math.cos((Math.PI * (bn - 1 - i)) / edge);
      out[s0 + i] = A * env * Math.sin((2 * Math.PI * BURST_HZ * i) / fs);
    }
  }
  const cn = Math.round(fs * 0.002); // 2 ms Hann-windowed 4 kHz click
  for (const cs of CLICK_STARTS) {
    const s0 = Math.round(fs * cs);
    for (let i = 0; i < cn; i++) {
      out[s0 + i] = A * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (cn - 1))) * Math.sin((2 * Math.PI * 4000 * i) / fs);
    }
  }
  return out;
}

/** 9 s stereo loop: LEFT only, RIGHT only, then BOTH. Other channel is exactly zero (hard pan). */
export function renderChannelId(fs: number, levelDb: number): { left: Float32Array; right: Float32Array } {
  const segN = Math.round(fs * CHANNEL_SEG_SEC);
  const left = new Float32Array(segN * 3);
  const right = new Float32Array(segN * 3);
  CHANNEL_ORDER.forEach((c, k) => {
    const s = renderSegment(fs, c, levelDb);
    const gl = c === 'R' ? 0 : c === 'C' ? CENTER_GAIN : 1;
    const gr = c === 'L' ? 0 : c === 'C' ? CENTER_GAIN : 1;
    for (let i = 0; i < segN; i++) { left[k * segN + i] = s[i] * gl; right[k * segN + i] = s[i] * gr; }
  });
  return { left, right };
}

// ---------------------------------------------------------------- polarity
export const POLARITY_SLOT_SEC = 4;
export type Polarity = 'in-phase' | 'inverted';

/** Even 4 s slots: both channels in phase. Odd slots: right channel inverted. */
export function polarityAt(t: number): { state: Polarity; slot: number } {
  const slot = Math.floor(Math.max(0, t) / POLARITY_SLOT_SEC);
  return { state: slot % 2 === 0 ? 'in-phase' : 'inverted', slot };
}
export const POLARITY_LOOP_SEC = POLARITY_SLOT_SEC * 2;

/** 8 s stereo loop of pink noise: L always +n; R = +n in slot 0, -n in slot 1. 10 ms dips at slot edges avoid clicks. */
export function renderPolarity(fs: number, levelDb: number, seed = 7): { left: Float32Array; right: Float32Array } {
  const n = makePinkLoop(fs, POLARITY_LOOP_SEC, levelDb, seed).samples;
  const left = new Float32Array(n.length);
  const right = new Float32Array(n.length);
  const slotN = Math.round(fs * POLARITY_SLOT_SEC);
  const dip = Math.round(fs * 0.005);
  for (let i = 0; i < n.length; i++) {
    const inSlot = i % slotN;
    const toEdge = Math.min(inSlot, slotN - 1 - inSlot);
    const env = toEdge >= dip ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * toEdge) / dip);
    const sign = Math.floor(i / slotN) % 2 === 0 ? 1 : -1;
    left[i] = n[i] * env;
    right[i] = n[i] * env * sign;
  }
  return { left, right };
}

// -------------------------------------------------------------- signal list
export type SignalId = 'channel' | 'sweep' | 'rattle' | 'pink' | 'polarity';
export interface SignalDef { id: SignalId; label: string }
export const SIGNALS: SignalDef[] = [
  { id: 'channel', label: 'Channel ID (L / R / both)' },
  { id: 'sweep', label: 'Log sweep 20 Hz - 20 kHz' },
  { id: 'rattle', label: 'Rattle sweep 20 - 200 Hz' },
  { id: 'pink', label: 'Pink noise' },
  { id: 'polarity', label: 'Polarity (in phase / R inverted)' },
];

export interface SignalState { label: ChanLabel; detail: string }

/** What to show at time t (seconds since the loop started) for a built-in signal. */
export function signalState(id: SignalId, t: number, p: { sweepSec: number; rattleSec: number }): SignalState {
  switch (id) {
    case 'channel': {
      const c = channelAt(t);
      const burst = c.tInSeg < 1.5 ? 'tone bursts' : 'clicks';
      return { label: c.label, detail: `${c.label === 'BOTH' ? 'both channels (-3 dB each)' : c.label.toLowerCase() + ' only'}, ${burst}` };
    }
    case 'sweep': case 'rattle': {
      const T = id === 'sweep' ? p.sweepSec : p.rattleSec;
      const [f0, f1] = id === 'sweep' ? [20, 20000] : [20, 200];
      const tt = t % (T + 1);
      return { label: 'BOTH', detail: tt < T ? `${logSweepFreq(tt, T, f0, f1).toFixed(0)} Hz` : 'gap' };
    }
    case 'pink': return { label: 'BOTH', detail: 'pink noise, both channels' };
    case 'polarity': {
      const s = polarityAt(t % POLARITY_LOOP_SEC);
      return { label: 'BOTH', detail: s.state === 'in-phase' ? 'IN PHASE (L+ R+)' : 'INVERTED (R polarity flipped)' };
    }
  }
}
