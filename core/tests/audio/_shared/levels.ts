// SPDX-License-Identifier: GPL-3.0-only
// Pure level maths shared by the audio tests (dBFS, RMS, peak, meter).

export const FLOOR_DB = -120;

export const dbToLin = (db: number): number => Math.pow(10, db / 20);
export const linToDb = (x: number): number => (x <= 1e-6 ? FLOOR_DB : Math.max(FLOOR_DB, 20 * Math.log10(x)));

export function rms(x: ArrayLike<number>): number {
  if (x.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / x.length);
}

export function peak(x: ArrayLike<number>): number {
  let p = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; }
  return p;
}

/** RMS and peak of a block in dBFS. */
export function meterFromSamples(x: ArrayLike<number>): { rmsDb: number; peakDb: number } {
  return { rmsDb: linToDb(rms(x)), peakDb: linToDb(peak(x)) };
}

/** Meter bar fill 0..1 for a dBFS value over a -60..0 scale. */
export const meterFill = (db: number): number => Math.min(1, Math.max(0, (db + 60) / 60));

export const fmtDb = (db: number): string => (db <= FLOOR_DB ? '-inf dBFS' : `${db.toFixed(1)} dBFS`);

/** Peak-hold: holds `prev` for `holdMs`, then decays at `decayDbPerSec`. */
export function peakHold(prev: { db: number; ageMs: number }, now: number, dtMs: number,
  holdMs = 1500, decayDbPerSec = 20): { db: number; ageMs: number } {
  if (now >= prev.db) return { db: now, ageMs: 0 };
  const age = prev.ageMs + dtMs;
  if (age <= holdMs) return { db: prev.db, ageMs: age };
  return { db: Math.max(now, prev.db - (decayDbPerSec * dtMs) / 1000), ageMs: age };
}
