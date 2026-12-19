// SPDX-License-Identifier: GPL-3.0-only
// Camera model (pinhole + one radial term), calibration from a checkerboard, and pixel -> angle conversion.
//
// Model: normalised ideal coordinates x_u = X/Z, y_u = Y/Z (camera frame, x right, y down, z forward).
//   distorted:  x_d = x_u * (1 + k1 * r_u^2),  r_u^2 = x_u^2 + y_u^2
//   pixel:      px = cx + f * x_d,  py = cy + f * y_d
// The principal point is assumed to sit at the image centre (cx = W/2, cy = H/2): a single photo of a flat
// board cannot separate it from a small board offset.
import type { CameraProfile, Pt } from './types';
import { solveLinear } from './homography';

const DEG = 180 / Math.PI;

export interface Board { cols: number; rows: number; squareMm: number; distanceMm: number }

/** Remove the radial term: pixel -> normalised ideal coordinates (x_u, y_u). */
export function undistortNormalized(p: CameraProfile, x: number, y: number): { x: number; y: number } {
  const xd = (x - p.cx) / p.focalPx, yd = (y - p.cy) / p.focalPx;
  let xu = xd, yu = yd;
  for (let i = 0; i < 24; i++) {
    const f = 1 + p.k1 * (xu * xu + yu * yu);
    xu = xd / f; yu = yd / f;
  }
  return { x: xu, y: yu };
}

/** Apply the radial term: normalised ideal -> pixel. */
export function distortToPixel(p: CameraProfile, xu: number, yu: number): Pt {
  const f = 1 + p.k1 * (xu * xu + yu * yu);
  return { x: p.cx + p.focalPx * xu * f, y: p.cy + p.focalPx * yu * f };
}

/** Unit ray (camera frame) through a pixel. */
export function pixelToRay(p: CameraProfile, x: number, y: number): [number, number, number] {
  const u = undistortNormalized(p, x, y);
  const n = Math.hypot(u.x, u.y, 1);
  return [u.x / n, u.y / n, 1 / n];
}

/** Angles of the ray through a pixel, in degrees: azimuth (positive right) and elevation (positive up) from the optical axis. */
export function pixelToAngle(p: CameraProfile, x: number, y: number): { azimuthDeg: number; elevationDeg: number } {
  const u = undistortNormalized(p, x, y);
  return { azimuthDeg: Math.atan(u.x) * DEG, elevationDeg: Math.atan2(-u.y, Math.hypot(u.x, 1)) * DEG };
}

/** Degrees per pixel on the optical axis. */
export function degPerPixel(p: CameraProfile): number { return Math.atan(1 / p.focalPx) * DEG; }

/** Horizontal field of view of the whole photo in degrees (distortion removed at the left/right edge midpoints). */
export function cameraHFovDeg(p: CameraProfile): number {
  const a = pixelToAngle(p, 0, p.cy).azimuthDeg, b = pixelToAngle(p, p.imageW, p.cy).azimuthDeg;
  return b - a;
}

interface Params { f: number; k1: number; tx: number; ty: number; roll: number }

function residuals(P: Params, pts: Pt[], board: Board, cx: number, cy: number): number[] {
  const out: number[] = [];
  const { cols, rows, squareMm: s, distanceMm: Z } = board;
  const co = Math.cos(P.roll), si = Math.sin(P.roll);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const X = (i - (cols - 1) / 2) * s, Y = (j - (rows - 1) / 2) * s;
    const xn = (X * co - Y * si + P.tx) / Z, yn = (X * si + Y * co + P.ty) / Z;
    const f = 1 + P.k1 * (xn * xn + yn * yn);
    const q = pts[j * cols + i];
    out.push(cx + P.f * xn * f - q.x, cy + P.f * yn * f - q.y);
  }
  return out;
}

/**
 * Calibrate a camera from the inner corners of a checkerboard (row-major, cols x rows, as returned by
 * detectCheckerboard) photographed fronto-parallel at a known distance.
 *
 * Fit (Levenberg-Marquardt, least squares on pixel error): focal length, k1, the board offset from the optical axis
 * (tx, ty in mm) and the board roll. ASSUMPTIONS: the board is flat and square-on to the camera (tilt of 5 degrees
 * costs about 0.4 % of focal length), `distanceMm` is the distance from the lens to the board plane, and the
 * principal point is the image centre. Use a board that fills at least half of the photo so k1 is well determined.
 */
export function calibrateCamera(corners: Pt[], board: Board, imageSize: { w: number; h: number }, name?: string): CameraProfile {
  const { cols, rows, squareMm, distanceMm } = board;
  if (cols < 3 || rows < 3) throw new Error('board needs at least 3 x 3 inner corners');
  if (corners.length !== cols * rows) throw new Error(`expected ${cols * rows} corners, got ${corners.length}`);
  if (!(squareMm > 0) || !(distanceMm > 0)) throw new Error('square size and distance must be positive');
  const cx = imageSize.w / 2, cy = imageSize.h / 2;
  // Initial guess from the lattice.
  let sp = 0, cnt = 0;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const p = corners[j * cols + i];
    if (i + 1 < cols) { const q = corners[j * cols + i + 1]; sp += Math.hypot(q.x - p.x, q.y - p.y); cnt++; }
    if (j + 1 < rows) { const q = corners[(j + 1) * cols + i]; sp += Math.hypot(q.x - p.x, q.y - p.y); cnt++; }
  }
  sp /= cnt;
  const f0 = (sp * distanceMm) / squareMm;
  let mx = 0, my = 0;
  for (const p of corners) { mx += p.x; my += p.y; }
  mx /= corners.length; my /= corners.length;
  let rx = 0, ry = 0;
  for (let j = 0; j < rows; j++) { const a = corners[j * cols], b = corners[j * cols + cols - 1]; rx += b.x - a.x; ry += b.y - a.y; }
  let P: Params = { f: f0, k1: 0, tx: ((mx - cx) / f0) * distanceMm, ty: ((my - cy) / f0) * distanceMm, roll: Math.atan2(ry, rx) };
  const keys: (keyof Params)[] = ['f', 'k1', 'tx', 'ty', 'roll'];
  const steps: Record<keyof Params, number> = { f: f0 * 1e-5, k1: 1e-5, tx: 1e-3, ty: 1e-3, roll: 1e-6 };
  const cost = (r: number[]): number => r.reduce((a, b) => a + b * b, 0);
  let r = residuals(P, corners, board, cx, cy);
  let c = cost(r);
  let lambda = 1e-3;
  for (let it = 0; it < 80; it++) {
    const n = r.length;
    const J: number[][] = keys.map((k) => {
      const hi = { ...P, [k]: P[k] + steps[k] }, lo = { ...P, [k]: P[k] - steps[k] };
      const rh = residuals(hi, corners, board, cx, cy), rl = residuals(lo, corners, board, cx, cy);
      return rh.map((v, i) => (v - rl[i]) / (2 * steps[k]));
    });
    const A = keys.map((_, a) => keys.map((__, b) => { let s = 0; for (let i = 0; i < n; i++) s += J[a][i] * J[b][i]; return s; }));
    const g = keys.map((_, a) => { let s = 0; for (let i = 0; i < n; i++) s += J[a][i] * r[i]; return s; });
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const M = A.map((row, a) => row.map((v, b) => (a === b ? v * (1 + lambda) + 1e-12 : v)));
      const d = solveLinear(M, g.map((v) => -v));
      if (!d) { lambda *= 10; continue; }
      const Q = { ...P };
      keys.forEach((k, a) => { Q[k] = P[k] + d[a]; });
      const rq = residuals(Q, corners, board, cx, cy);
      const cq = cost(rq);
      if (cq < c) {
        const rel = (c - cq) / Math.max(c, 1e-12);
        P = Q; r = rq; c = cq; lambda = Math.max(lambda / 3, 1e-9); improved = true;
        if (rel < 1e-12) it = 1000;
        break;
      }
      lambda *= 4;
    }
    if (!improved) break;
  }
  return { name, imageW: imageSize.w, imageH: imageSize.h, cx, cy, focalPx: P.f, k1: P.k1, residualPx: Math.sqrt(c / corners.length) };
}
