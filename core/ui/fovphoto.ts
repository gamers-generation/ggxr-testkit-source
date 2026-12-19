// SPDX-License-Identifier: GPL-3.0-only
// FOV method B, the non-DOM part of the photo dialog: calibrate a camera from a board photo, measure from corners,
// camera profile storage. The dialog (core/ui/fovdialog.ts) only decodes images and draws.
import type { FovResult } from '../types';
import {
  calibrateCamera, detectCheckerboard, detectMarkers, layoutBoard, measureFov, refineCorner,
  type CameraProfile, type PhotoImage, type Pt, type ScreenCorners,
} from '../fov';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export interface CalibrateInput {
  cols: number;
  rows: number;
  /** One square, measured with a ruler (mm). */
  squareMm: number;
  /** Distance from the camera lens to the screen (mm). */
  distanceMm: number;
  name: string;
}

export type CalibrateOutcome =
  | { ok: true; profile: CameraProfile; corners: Pt[]; spacingPx: number; hFovDeg: number }
  | { ok: false; reason: string };

export function checkCalibrateInput(i: CalibrateInput): string | null {
  if (!i.name.trim()) return 'Give the camera a name, for example "Osmo Pocket 3 wide".';
  if (!(i.squareMm >= 1 && i.squareMm <= 500)) return 'Enter the size of one square in millimetres (measure it with a ruler).';
  if (!(i.distanceMm >= 20 && i.distanceMm <= 20000)) return 'Enter the distance from the lens to the screen in millimetres.';
  if (!(Number.isInteger(i.cols) && i.cols >= 4 && i.cols <= 20 && Number.isInteger(i.rows) && i.rows >= 3 && i.rows <= 14)) return 'The board size must match the test (default 9 x 6 inner corners).';
  return null;
}

/** Photo of the board view -> camera profile (focal length in px, k1, residual). */
export function calibrateFromPhoto(photo: PhotoImage, input: CalibrateInput): CalibrateOutcome {
  const bad = checkCalibrateInput(input);
  if (bad) return { ok: false, reason: bad };
  const det = detectCheckerboard(photo, input.cols, input.rows);
  if (!det.ok) return { ok: false, reason: det.reason };
  try {
    const profile = calibrateCamera(det.corners, { cols: input.cols, rows: input.rows, squareMm: input.squareMm, distanceMm: input.distanceMm }, { w: photo.width, h: photo.height }, input.name.trim());
    if (!Number.isFinite(profile.focalPx) || profile.focalPx <= 0) return { ok: false, reason: 'The calibration did not converge. Check the square size and the distance.' };
    const hFovDeg = (2 * Math.atan(photo.width / 2 / profile.focalPx) * 180) / Math.PI;
    return { ok: true, profile, corners: det.corners, spacingPx: det.spacingPx, hFovDeg };
  } catch (err) {
    return { ok: false, reason: String(err instanceof Error ? err.message : err) };
  }
}

/** Square size in device pixels that the fov-camera test draws on a screen of this size. */
export function boardSquarePx(screenW: number, screenH: number, cols: number, rows: number): number {
  return layoutBoard(screenW, screenH, cols, rows).squarePx;
}

/** Use a profile for a photo of a different resolution (same aspect): scale the focal length and the centre. */
export function profileForPhoto(p: CameraProfile, w: number, h: number): { ok: true; profile: CameraProfile; scaled: boolean } | { ok: false; reason: string } {
  if (p.imageW === w && p.imageH === h) return { ok: true, profile: p, scaled: false };
  const sx = w / p.imageW, sy = h / p.imageH;
  if (Math.abs(sx / sy - 1) > 0.01) return { ok: false, reason: `This photo is ${w} x ${h}, but "${p.name ?? 'the profile'}" was calibrated at ${p.imageW} x ${p.imageH}. Use the same camera mode (same aspect ratio) or calibrate again.` };
  return { ok: true, scaled: true, profile: { ...p, imageW: w, imageH: h, cx: p.cx * sx, cy: p.cy * sy, focalPx: p.focalPx * sx, residualPx: p.residualPx * sx } };
}

export type DetectOutcome = { ok: true; corners: ScreenCorners } | { ok: false; reason: string };

export function detectScreen(photo: PhotoImage): DetectOutcome {
  const r = detectMarkers(photo);
  return r.ok ? { ok: true, corners: r.corners } : { ok: false, reason: r.reason };
}

export type CornerName = 'tl' | 'tr' | 'bl' | 'br';
export const CORNER_NAMES: readonly CornerName[] = ['tl', 'tr', 'bl', 'br'];
export const CORNER_LABEL: Record<CornerName, string> = { tl: 'top-left', tr: 'top-right', bl: 'bottom-left', br: 'bottom-right' };

/** Snap a clicked or dragged point to the marker corner when one is near. */
export function snapCorner(photo: PhotoImage, pt: Pt, name: CornerName): Pt {
  const r = refineCorner(photo, pt, { expect: name });
  return { x: r.x, y: r.y };
}

export function measureFromCorners(profile: CameraProfile, corners: ScreenCorners, screenPx: { w: number; h: number }, viewDistM = 4): FovResult {
  return measureFov(profile, corners, screenPx, { viewDistM });
}

/** Equal-weight check used by the dialog: corners must form a plausible quadrilateral in the photo. */
export function cornersLookValid(c: ScreenCorners, w: number, h: number): string | null {
  const pts = [c.tl, c.tr, c.bl, c.br];
  if (pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return 'A corner is missing.';
  if (pts.some((p) => p.x < -w * 0.2 || p.x > w * 1.2 || p.y < -h * 0.2 || p.y > h * 1.2)) return 'A corner is far outside the photo.';
  if (!(c.tl.x < c.tr.x && c.bl.x < c.br.x && c.tl.y < c.bl.y && c.tr.y < c.br.y)) return 'The corners are in the wrong order (top-left, top-right, bottom-left, bottom-right) or the photo is rotated by more than 45 degrees.';
  return null;
}

// ---- camera profile storage (userData/camera-profiles.json) --------------------------------------------------------

export function parseProfile(v: unknown): CameraProfile | null {
  if (!isObj(v)) return null;
  if (!isNum(v.imageW) || !isNum(v.imageH) || !isNum(v.cx) || !isNum(v.cy) || !isNum(v.focalPx) || !isNum(v.k1) || !isNum(v.residualPx)) return null;
  if (v.imageW < 16 || v.imageH < 16 || v.focalPx <= 0) return null;
  return {
    ...(typeof v.name === 'string' && v.name.trim() ? { name: v.name.trim().slice(0, 80) } : {}),
    imageW: v.imageW, imageH: v.imageH, cx: v.cx, cy: v.cy, focalPx: v.focalPx, k1: v.k1, residualPx: v.residualPx,
  };
}

export function parseProfiles(input: unknown): CameraProfile[] {
  let v = input;
  if (typeof input === 'string') { try { v = JSON.parse(input); } catch { return []; } }
  const list = Array.isArray(v) ? v : isObj(v) && Array.isArray(v.profiles) ? v.profiles : [];
  const out: CameraProfile[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    const p = parseProfile(x);
    if (!p) continue;
    const key = `${p.name ?? ''}|${p.imageW}x${p.imageH}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/** Add or replace a profile with the same name and size. */
export function upsertProfile(list: readonly CameraProfile[], p: CameraProfile): CameraProfile[] {
  return [...list.filter((x) => !(x.name === p.name && x.imageW === p.imageW && x.imageH === p.imageH)), p];
}

export const profileLabel = (p: CameraProfile): string => `${p.name ?? 'camera'} (${p.imageW}×${p.imageH}, f ${p.focalPx.toFixed(0)} px)`;

/** Rescale an image that is too big for memory: factor to apply to both sides (1 = keep). */
export function decodeScale(w: number, h: number, maxPixels = 40_000_000): number {
  return w * h <= maxPixels ? 1 : Math.sqrt(maxPixels / (w * h));
}
