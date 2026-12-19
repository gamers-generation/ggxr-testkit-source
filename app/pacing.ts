// SPDX-License-Identifier: GPL-3.0-only
// Frame-pacing mismatch detection (pure, unit-tested): rAF can follow another display's vsync on multi-monitor Windows.
export interface PacingMismatch { measuredHz: number; displayHz: number }

export const PACING_TOLERANCE = 0.02;

/** Returns the mismatch when measured differs from the display's OS refresh by more than `tolerance` (fraction), else null.
 *  Unknown inputs (<= 0 or non-finite) never flag. */
export function pacingMismatch(measuredHz: number, displayHz: number, tolerance = PACING_TOLERANCE): PacingMismatch | null {
  if (!Number.isFinite(measuredHz) || !Number.isFinite(displayHz) || measuredHz <= 0 || displayHz <= 0) return null;
  return Math.abs(measuredHz - displayHz) / displayHz > tolerance ? { measuredHz, displayHz } : null;
}

export const PACING_FIX = 'make this display the main display in Windows Settings > Display, or set both displays to the same refresh rate.';

export function pacingMessage(m: PacingMismatch): string {
  const f = (n: number) => String(Math.round(n * 10) / 10);
  return `Frame pacing follows another display (measured ${f(m.measuredHz)} Hz, this display ${f(m.displayHz)} Hz). Motion tests will be wrong. Fix: ${PACING_FIX}`;
}
