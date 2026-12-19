// SPDX-License-Identifier: GPL-3.0-only
// Phone microphone as a rough sound level meter (pure maths; the DOM part is in measure.ts).
// A block of samples -> Hann window -> FFT -> per-bin A, C or Z weighting -> mean square -> dB relative to full scale.
// SPL = dBFS + offset. Without a calibration the offset is the Android CDD nominal input level (a 90 dB SPL 1 kHz tone
// gives an RMS of 2500 on a 16-bit scale, so 0 dBFS = about 112.4 dB SPL). Real phones differ by several dB, so an
// uncalibrated reading is labelled as such everywhere.
import type { Weighting } from '../../core/tests/audio/spl-log/spl';

/** dB SPL at 0 dBFS (full-scale mean square 1) from Android CDD 5.4: 20*log10(32768/2500) + 90. */
export const NOMINAL_OFFSET_DB = Math.round((20 * Math.log10(32768 / 2500) + 90) * 10) / 10;
export const CAL_KEY = 'ggxr.android.mic-calibration.v1';

/** A-weighting in dB (IEC 61672, 0 dB at 1 kHz). */
export function aWeightDb(f: number): number {
  if (f <= 0) return -Infinity;
  const f2 = f * f;
  const ra = (12194 ** 2 * f2 * f2) / ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2));
  return 20 * Math.log10(ra) + 2.0;
}

/** C-weighting in dB (0 dB at 1 kHz). */
export function cWeightDb(f: number): number {
  if (f <= 0) return -Infinity;
  const f2 = f * f;
  const rc = (12194 ** 2 * f2) / ((f2 + 20.6 ** 2) * (f2 + 12194 ** 2));
  return 20 * Math.log10(rc) + 0.06;
}

export function weightGain2(w: Weighting, f: number): number {
  if (w === 'Z') return f > 0 ? 1 : 0;
  const db = w === 'A' ? aWeightDb(f) : cWeightDb(f);
  return Number.isFinite(db) ? 10 ** (db / 10) : 0;
}

/** In-place radix-2 FFT. re/im length must be a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (n & (n - 1)) throw new Error('FFT size must be a power of two');
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/** Weighted mean square of one block (full scale = 1). The block length must be a power of two. DC is dropped. */
export function weightedMeanSquare(samples: ArrayLike<number>, sampleRate: number, w: Weighting): number {
  const n = samples.length;
  const re = new Float64Array(n), im = new Float64Array(n);
  let sw2 = 0;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += samples[i];
  mean /= n;
  for (let i = 0; i < n; i++) {
    const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    re[i] = (samples[i] - mean) * win;
    sw2 += win * win;
  }
  fft(re, im);
  let p = 0;
  for (let k = 1; k < n; k++) {
    const f = (Math.min(k, n - k) * sampleRate) / n;
    p += (re[k] * re[k] + im[k] * im[k]) * weightGain2(w, f);
  }
  return p / (n * sw2);
}

export const msToDb = (ms: number): number => (ms > 0 ? 10 * Math.log10(ms) : -Infinity);

/** Energy average (Leq) and maximum of block levels. */
export class LevelMeter {
  private energy = 0;
  private seconds = 0;
  private maxMs = 0;
  add(meanSquare: number, seconds: number): void {
    if (!(meanSquare >= 0) || !(seconds > 0)) return;
    this.energy += meanSquare * seconds;
    this.seconds += seconds;
    if (meanSquare > this.maxMs) this.maxMs = meanSquare;
  }
  get duration(): number { return this.seconds; }
  /** Leq in dBFS (-Infinity before any block). */
  leqDbfs(): number { return this.seconds > 0 ? msToDb(this.energy / this.seconds) : -Infinity; }
  maxDbfs(): number { return msToDb(this.maxMs); }
  reset(): void { this.energy = 0; this.seconds = 0; this.maxMs = 0; }
}

export interface MicCalibration { offsetDb: number; calibrated: boolean; note?: string }

export const DEFAULT_CAL: MicCalibration = { offsetDb: NOMINAL_OFFSET_DB, calibrated: false };

export function parseCalibration(raw: string | null): MicCalibration {
  if (!raw) return DEFAULT_CAL;
  try {
    const o = JSON.parse(raw) as Partial<MicCalibration>;
    if (typeof o.offsetDb === 'number' && Number.isFinite(o.offsetDb) && o.offsetDb > 40 && o.offsetDb < 200 && o.calibrated === true) {
      return { offsetDb: Math.round(o.offsetDb * 10) / 10, calibrated: true, ...(typeof o.note === 'string' ? { note: o.note.slice(0, 120) } : {}) };
    }
  } catch { /* fall through */ }
  return DEFAULT_CAL;
}

/** Offset that makes the current phone reading (dBFS) equal a reference meter reading (dB SPL). */
export function offsetFromReference(referenceDb: number, measuredDbfs: number): number | null {
  if (!Number.isFinite(referenceDb) || !Number.isFinite(measuredDbfs) || referenceDb < 20 || referenceDb > 140) return null;
  const off = referenceDb - measuredDbfs;
  return off > 40 && off < 200 ? Math.round(off * 10) / 10 : null;
}

export const splFromDbfs = (dbfs: number, cal: MicCalibration): number => Math.round((dbfs + cal.offsetDb) * 10) / 10;

/** Text that goes with every phone-mic reading (notes field and the scorecard summary). */
export function calibrationLabel(cal: MicCalibration): string {
  return cal.calibrated ? `phone mic, calibrated (offset ${cal.offsetDb.toFixed(1)} dB)` : 'phone mic, uncalibrated';
}
