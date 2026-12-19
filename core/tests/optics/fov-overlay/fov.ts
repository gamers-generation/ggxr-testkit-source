// SPDX-License-Identifier: GPL-3.0-only
// Pure maths for PLAN 4.9 method A (real-world overlay FOV). No DOM, no canvas.
//
// Setup: the viewer stands distance d from a flat wall with two marks w apart (and optionally two
// marks h apart). The virtual screen is a flat plane of `screenPx` square pixels. The user drags
// the frame so its edges sit on the marks; the frame is `framePx` wide.
//
// Two ways to scale the measurement up to the full screen:
//
//  1. ANGLE-LINEAR (naive):  FOV = 2*atan(w/2d) * (screenPx / framePx)
//     Assumes the angle per pixel is constant across the screen. A flat screen does NOT behave
//     that way: pixels near the edges subtend smaller angles (pixel spacing is linear in tan(angle),
//     not in angle), so the naive form over-estimates wide fields of view. It is kept only for
//     comparison (fovLinearDeg).
//
//  2. TANGENT-CORRECT (used):  FOV = 2*atan( (screenPx/framePx) * tan(atan(w/2d)) )
//                                  = 2*atan( screenPx * w / (2 * d * framePx) )
//     On a flat virtual screen (the model every glasses/headset image plane uses) the offset of a
//     pixel from the optical axis is proportional to tan(angle). The wall is also flat and
//     perpendicular to the view axis, so a wall mark at lateral offset x subtends tan = x/d. Hence
//     framePx pixels cover tan-difference w/d, i.e. k = w / (d * framePx) tan-units per pixel, and
//     this holds even if the frame is not centred on the axis. The full screen spans screenPx*k in
//     tan-units; with the optical axis at the screen centre, the half-angle is atan(screenPx*k/2).
//     Both forms agree for small FOV and diverge as the FOV grows (see the unit tests).
//
// Vertical: same with h and the frame height (or, when no marker height is given, the same k is
// used for the vertical axis, i.e. square pixels: verticalDerived = true).
// Diagonal: tan-half-diagonal = hypot(tanHalfH, tanHalfV) (flat screen), FOV_D = 2*atan(that).
// PPD (pixels per degree, averaged over the width) = screenW / FOV_H(deg); centre PPD = 1/atan(k) in deg.
// Equivalent screen at viewing distance D: width = 2*D*tanHalfH, height = 2*D*tanHalfV, diagonal inches = hypot/2.54.

import type { DisplayIdentity } from '../../../types';

export const DEG = 180 / Math.PI;
export const READINGS_NEEDED = 3;

export interface Reading { frameW: number; frameH: number }

export interface FovInputs {
  distanceCm: number;
  widthCm: number;
  heightCm?: number;     // optional; 0/undefined -> vertical derived from the horizontal scale
  screenW: number;       // device px
  screenH: number;
  viewDistM: number;     // equivalent-screen viewing distance
}

export interface FovResult {
  fovH: number; fovV: number; fovD: number;   // degrees
  fovHLinear: number;                          // naive angle-linear H FOV, for comparison
  ppd: number;                                 // screenW / fovH
  ppdCentre: number;                           // pixels per degree at the screen centre
  tanHalfH: number; tanHalfV: number;
  verticalDerived: boolean;
  frameW: number; frameH: number;              // the (averaged) frame sizes used
  equivalent: { widthCm: number; heightCm: number; diagIn: number; distM: number };
}

/** Half-angle (rad) subtended by the marker at the viewer: atan(w / 2d). */
export const markerHalfAngle = (widthCm: number, distanceCm: number): number => Math.atan(widthCm / (2 * distanceCm));

/** Tangent per pixel: k = mark / (d * framePx). */
export const tanPerPx = (markCm: number, distanceCm: number, framePx: number): number => markCm / (distanceCm * framePx);

/** Tangent-correct full FOV (degrees): 2*atan(screenPx * mark / (2 * d * framePx)). */
export function fovTangentDeg(markCm: number, distanceCm: number, framePx: number, screenPx: number): number {
  return 2 * Math.atan((screenPx * tanPerPx(markCm, distanceCm, framePx)) / 2) * DEG;
}

/** Naive angle-linear FOV (degrees): 2*atan(w/2d) * screenPx / framePx. Over-estimates wide FOVs. */
export function fovLinearDeg(markCm: number, distanceCm: number, framePx: number, screenPx: number): number {
  return 2 * markerHalfAngle(markCm, distanceCm) * (screenPx / framePx) * DEG;
}

const pos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

export function averageReadings(rs: Reading[]): Reading | null {
  if (!rs.length) return null;
  return {
    frameW: rs.reduce((a, r) => a + r.frameW, 0) / rs.length,
    frameH: rs.reduce((a, r) => a + r.frameH, 0) / rs.length,
  };
}

/** Peak-to-peak spread of the horizontal readings in px. */
export const spreadPx = (rs: Reading[]): number =>
  rs.length ? Math.max(...rs.map((r) => r.frameW)) - Math.min(...rs.map((r) => r.frameW)) : 0;

export function computeFov(inp: FovInputs, frameW: number, frameH: number): FovResult | null {
  if (!pos(inp.distanceCm) || !pos(inp.widthCm) || !pos(frameW) || !pos(inp.screenW) || !pos(inp.screenH)) return null;
  const kh = tanPerPx(inp.widthCm, inp.distanceCm, frameW);
  const hasV = pos(inp.heightCm) && pos(frameH);
  const kv = hasV ? tanPerPx(inp.heightCm as number, inp.distanceCm, frameH) : kh;
  const tanHalfH = (inp.screenW * kh) / 2;
  const tanHalfV = (inp.screenH * kv) / 2;
  const fovH = 2 * Math.atan(tanHalfH) * DEG;
  const fovV = 2 * Math.atan(tanHalfV) * DEG;
  const fovD = 2 * Math.atan(Math.hypot(tanHalfH, tanHalfV)) * DEG;
  const D = (pos(inp.viewDistM) ? inp.viewDistM : 4) * 100;
  const wCm = 2 * D * tanHalfH, hCm = 2 * D * tanHalfV;
  return {
    fovH, fovV, fovD,
    fovHLinear: fovLinearDeg(inp.widthCm, inp.distanceCm, frameW, inp.screenW),
    ppd: inp.screenW / fovH,
    ppdCentre: 1 / (Math.atan(kh) * DEG),
    tanHalfH, tanHalfV,
    verticalDerived: !hasV,
    frameW, frameH,
    equivalent: { widthCm: wCm, heightCm: hCm, diagIn: Math.hypot(wCm, hCm) / 2.54, distM: D / 100 },
  };
}

/** Result from the mean of the readings (mean frame px, then the maths above). */
export function resultFromReadings(inp: FovInputs, rs: Reading[]): FovResult | null {
  const a = averageReadings(rs);
  return a ? computeFov(inp, a.frameW, a.frameH) : null;
}

// ---- persistence -------------------------------------------------------------------------------

export interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void }

export const storageKey = (id: DisplayIdentity | undefined, screenW: number, screenH: number): string =>
  `ggxr.fov.${id?.productCode || 'unknown'}.${screenW}x${screenH}`;

export interface SavedFov {
  savedAt: string;
  inputs: FovInputs;
  readings: Reading[];
  result: FovResult;
}

export function saveFov(store: StorageLike | undefined, key: string, rec: SavedFov): boolean {
  if (!store) return false;
  try { store.setItem(key, JSON.stringify(rec)); return true; } catch { return false; }
}

export function loadFov(store: StorageLike | undefined, key: string): SavedFov | null {
  if (!store) return null;
  try {
    const s = store.getItem(key);
    return s ? (JSON.parse(s) as SavedFov) : null;
  } catch { return null; }
}

// ---- text --------------------------------------------------------------------------------------

export const fmtSize = (cm: { w: number; h: number }): string => `${cm.w} x ${cm.h} cm`;

export function resultLines(r: FovResult, reported?: { w: number; h: number }): string[] {
  const lines = [
    `H ${r.fovH.toFixed(1)}°   V ${r.fovV.toFixed(1)}°${r.verticalDerived ? ' (from aspect)' : ''}   D ${r.fovD.toFixed(1)}°`,
    `${r.ppd.toFixed(1)} PPD (centre ${r.ppdCentre.toFixed(1)})`,
    `≈ ${Math.round(r.equivalent.diagIn)}-inch screen at ${r.equivalent.distM} m`,
  ];
  if (reported) lines.push(`Reported size: ${fmtSize(reported)} (EDID, reported – not measured)`);
  return lines;
}
