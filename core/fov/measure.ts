// SPDX-License-Identifier: GPL-3.0-only
// FOV (method B) from the four screen corners seen by a calibrated camera.
import type { FovResult } from '../types';
import type { CameraProfile, Pt, ScreenCorners } from './types';
import { applyH, homography4 } from './homography';
import { undistortNormalized } from './camera';

const DEG = 180 / Math.PI;
type V3 = [number, number, number];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const n = Math.hypot(a[0], a[1], a[2]); return [a[0] / n, a[1] / n, a[2] / n]; };
const sub = (a: V3, b: V3, k: number): V3 => [a[0] - k * b[0], a[1] - k * b[1], a[2] - k * b[2]];
const angle = (a: V3, b: V3): number => Math.atan2(Math.hypot(...cross(a, b)), dot(a, b)) * DEG;

export interface MeasureOpts {
  /** Viewing distance for the equivalent flat screen, metres (default 4). */
  viewDistM?: number;
  /** Where the centre marker sits on the screen, in screen px (default w/2, h/2). */
  centrePx?: Pt;
}

/** Splits the angle between two edge rays at the optical axis: [from edge A to the axis, from the axis to edge B]. */
function splitAtAxis(a: V3, b: V3): { first: number; second: number; total: number } {
  const n = norm(cross(a, b));
  const axis: V3 = [0, 0, 1];
  const ah = sub(axis, n, dot(axis, n));
  const e1 = a;
  const e2 = norm(sub(b, a, dot(b, a)));
  const total = angle(a, b);
  const first = Math.atan2(dot(ah, e2), dot(ah, e1)) * DEG;
  return { first, second: total - first, total };
}

/**
 * Measure the FOV of a flat virtual screen from the four corner points seen in a photo.
 *
 * The corners are un-distorted with the camera profile and turned into rays from the camera centre (= where the eye
 * goes). A homography from screen pixels to the undistorted image plane gives the rays through the edge midpoints:
 *  H = angle(left-mid ray, right-mid ray), V = angle(top-mid, bottom-mid), D = mean of the two corner diagonals.
 * Per-edge half angles split H and V at the camera axis (the point of the photo's optical axis), so an off-centre
 * eye position or asymmetric optics shows up as left != right. Invariant to roll and tilt of the camera.
 * PPD = screen width px / H. The equivalent screen is flat and tangent-correct: width = 2 d tan(H/2).
 * `residualDeg` (only with a centre point) = angle between the centre ray predicted from the corners and the observed one.
 */
export function measureFov(profile: CameraProfile, corners: ScreenCorners, screenPx: { w: number; h: number }, opts: MeasureOpts = {}): FovResult {
  const { w, h } = screenPx;
  const un = (p: Pt): Pt => undistortNormalized(profile, p.x, p.y);
  const src: Pt[] = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  const dst: Pt[] = [un(corners.tl), un(corners.tr), un(corners.br), un(corners.bl)];
  const H = homography4(src, dst);
  if (!H) throw new Error('corner points are degenerate');
  const ray = (sx: number, sy: number): V3 => { const q = applyH(H, sx, sy); return norm([q.x, q.y, 1]); };
  const L = ray(0, h / 2), R = ray(w, h / 2), T = ray(w / 2, 0), B = ray(w / 2, h);
  const hs = splitAtAxis(L, R), vs = splitAtAxis(T, B);
  const d1 = angle(ray(0, 0), ray(w, h)), d2 = angle(ray(w, 0), ray(0, h));
  const hDeg = hs.total, vDeg = vs.total, dDeg = (d1 + d2) / 2;
  const viewDistM = opts.viewDistM && opts.viewDistM > 0 ? opts.viewDistM : 4;
  const wm = 2 * viewDistM * Math.tan((hDeg / 2) / DEG), hm = 2 * viewDistM * Math.tan((vDeg / 2) / DEG);
  const out: FovResult = {
    method: 'B',
    hDeg, vDeg, dDeg,
    ppd: w / hDeg,
    screenPx: { w, h },
    perEdgeDeg: { left: hs.first, right: hs.second, top: vs.first, bottom: vs.second },
    equivalentScreen: { diagIn: Math.hypot(wm, hm) / 0.0254, atM: viewDistM },
    cameraProfile: profile.name,
  };
  if (corners.centre) {
    const c = opts.centrePx ?? { x: w / 2, y: h / 2 };
    const pred = ray(c.x, c.y);
    const q = un(corners.centre);
    out.residualDeg = angle(pred, norm([q.x, q.y, 1]));
  }
  return out;
}
