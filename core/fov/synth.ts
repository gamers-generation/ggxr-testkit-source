// SPDX-License-Identifier: GPL-3.0-only
// Synthetic photos for the tests: the real on-screen patterns as seen by a virtual pinhole camera.
// No DOM needed. The camera sits at the eye position; the (flat) virtual screen is one unit away, so a screen with
// horizontal FOV H has half width tan(H/2). Pose = rotation of the camera about its own centre (yaw, pitch, roll).
import type { CameraProfile, PhotoImage, Pt, ScreenCorners } from './types';
import { gaussBlur } from './image';
import { distortToPixel } from './camera';
import { boardIsBlack, layoutBoard, layoutMeasure, rasterMeasure } from './pattern';

const RAD = Math.PI / 180;

export interface SynthCam { width: number; height: number; focalPx: number; k1: number }
export interface SynthPose { yawDeg?: number; pitchDeg?: number; rollDeg?: number }
export interface SynthOpts {
  /** Gaussian blur sigma (px of the photo). */
  blurSigma?: number;
  /** Gaussian noise sigma (grey levels). */
  noiseSigma?: number;
  /** Brightness falloff at the image corner (0..1): gain = 1 - vignette * (r / r_corner)^2. */
  vignette?: number;
  /** Gain on the scene (1 = white shows as 255). */
  exposure?: number;
  /** Black level added (grey levels). */
  blackLevel?: number;
  /** Supersampling per axis (1..3). */
  ss?: number;
  seed?: number;
  /** Brightness of whatever surrounds the screen (bezel / room), 0..255. */
  outside?: number;
}

export interface SynthPhoto { image: PhotoImage; profile: CameraProfile }

function mulberry32(a: number): () => number {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

type Mat = number[];
const mul = (a: Mat, b: Mat): Mat => { const o = new Array<number>(9).fill(0); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j]; return o; };
const rotX = (t: number): Mat => [1, 0, 0, 0, Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t)];
const rotY = (t: number): Mat => [Math.cos(t), 0, Math.sin(t), 0, 1, 0, -Math.sin(t), 0, Math.cos(t)];
const rotZ = (t: number): Mat => [Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t), 0, 0, 0, 1];
/** Camera-to-scene rotation. */
export function poseMatrix(p: SynthPose): Mat { return mul(rotY((p.yawDeg ?? 0) * RAD), mul(rotX((p.pitchDeg ?? 0) * RAD), rotZ((p.rollDeg ?? 0) * RAD))); }

export function synthProfile(cam: SynthCam): CameraProfile {
  return { name: 'synthetic', imageW: cam.width, imageH: cam.height, cx: cam.width / 2, cy: cam.height / 2, focalPx: cam.focalPx, k1: cam.k1, residualPx: 0 };
}

/** Render with a scene function mapping a scene-frame ray (x, y, z; z > 0 forward) to a grey value 0..255. */
function render(cam: SynthCam, pose: SynthPose, opts: SynthOpts, scene: (x: number, y: number, z: number) => number): SynthPhoto {
  const { width: W, height: H } = cam;
  const ss = Math.max(1, Math.min(3, opts.ss ?? 2));
  const R = poseMatrix(pose);
  const cx = W / 2, cy = H / 2, f = cam.focalPx, k1 = cam.k1;
  let img: Float32Array = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let acc = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const xd = (x + (sx + 0.5) / ss - cx) / f, yd = (y + (sy + 0.5) / ss - cy) / f;
      let xu = xd, yu = yd;
      for (let i = 0; i < 8; i++) { const g = 1 + k1 * (xu * xu + yu * yu); xu = xd / g; yu = yd / g; }
      acc += scene(R[0] * xu + R[1] * yu + R[2], R[3] * xu + R[4] * yu + R[5], R[6] * xu + R[7] * yu + R[8]);
    }
    img[y * W + x] = acc / (ss * ss);
  }
  if (opts.blurSigma) img = gaussBlur(img, W, H, opts.blurSigma);
  const rnd = mulberry32(opts.seed ?? 1);
  const gain = opts.exposure ?? 1, black = opts.blackLevel ?? 0, vig = opts.vignette ?? 0, ns = opts.noiseSigma ?? 0;
  const rc = Math.hypot(cx, cy);
  const out = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / rc;
    let v = black + gain * img[y * W + x] * (1 - vig * r * r);
    if (ns > 0) { const u1 = Math.max(rnd(), 1e-12), u2 = rnd(); v += ns * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2); }
    out[y * W + x] = v;
  }
  return { image: { width: W, height: H, data: out }, profile: synthProfile(cam) };
}

export interface MarkerPhotoSpec {
  /** Screen resolution in px and the horizontal FOV of the virtual screen in degrees (flat, square pixels). */
  screen: { w: number; h: number; hFovDeg: number };
  markerPct?: number;
  cam: SynthCam;
  /** Camera rotation about its own centre (aim error and roll). */
  pose?: SynthPose;
  /** Tilt of the virtual screen plane about its own centre (gives the perspective seen in the photo). */
  screenTilt?: SynthPose;
  opts?: SynthOpts;
}

export interface MarkerPhoto extends SynthPhoto {
  /** True screen corners / centre in the photo (continuous image px), and the true FOV (angle between the edge-midpoint rays). */
  truth: { corners: ScreenCorners; hDeg: number; vDeg: number };
}

export function trueVFovDeg(screen: { w: number; h: number; hFovDeg: number }): number {
  return 2 * Math.atan(Math.tan((screen.hFovDeg * RAD) / 2) * (screen.h / screen.w)) / RAD;
}

const angleBetween = (a: number[], b: number[]): number => {
  const d = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(a[0], a[1], a[2]) * Math.hypot(b[0], b[1], b[2]));
  return Math.acos(Math.max(-1, Math.min(1, d))) / RAD;
};

/** Photo of the Measure view. */
export function renderMarkerPhoto(spec: MarkerPhotoSpec): MarkerPhoto {
  const { w, h } = spec.screen;
  const layout = layoutMeasure(w, h, spec.markerPct ?? 6);
  const bm = rasterMeasure(layout);
  const hw = Math.tan((spec.screen.hFovDeg * RAD) / 2), hh = (hw * h) / w;
  const outside = spec.opts?.outside ?? 0;
  const Rs = poseMatrix(spec.screenTilt ?? {});
  const n = [Rs[2], Rs[5], Rs[8]];
  const nC = n[2]; // n . C with C = (0, 0, 1)
  const photo = render(spec.cam, spec.pose ?? {}, spec.opts ?? {}, (x, y, z) => {
    const den = n[0] * x + n[1] * y + n[2] * z;
    if (z <= 1e-6 || den <= 1e-9) return outside;
    const t = nC / den;
    const px = t * x, py = t * y, pz = t * z - 1;
    // local screen coordinates: Rs^T (P - C)
    const lx = Rs[0] * px + Rs[3] * py + Rs[6] * pz, ly = Rs[1] * px + Rs[4] * py + Rs[7] * pz;
    const u = ((lx / hw + 1) / 2) * w, v = ((ly / hh + 1) / 2) * h;
    if (u < 0 || v < 0 || u >= w || v >= h) return outside;
    return bm[(v | 0) * w + (u | 0)];
  });
  const R = poseMatrix(spec.pose ?? {});
  const profile = photo.profile;
  /** Scene point of a local screen coordinate (-1..1 scaled by hw / hh). */
  const scenePt = (lx: number, ly: number): number[] => [Rs[0] * lx + Rs[1] * ly, Rs[3] * lx + Rs[4] * ly, Rs[6] * lx + Rs[7] * ly + 1];
  const proj = (sx: number, sy: number): Pt => {
    const P = scenePt(((sx / w) * 2 - 1) * hw, ((sy / h) * 2 - 1) * hh);
    const cx = R[0] * P[0] + R[3] * P[1] + R[6] * P[2], cy = R[1] * P[0] + R[4] * P[1] + R[7] * P[2], cz = R[2] * P[0] + R[5] * P[1] + R[8] * P[2];
    return distortToPixel(profile, cx / cz, cy / cz);
  };
  const corners: ScreenCorners = { tl: proj(0, 0), tr: proj(w, 0), bl: proj(0, h), br: proj(w, h), centre: proj(layout.centrePx.x, layout.centrePx.y) };
  const hDeg = angleBetween(scenePt(-hw, 0), scenePt(hw, 0)), vDeg = angleBetween(scenePt(0, -hh), scenePt(0, hh));
  return { ...photo, truth: { corners, hDeg, vDeg } };
}

export interface BoardPhotoSpec {
  /** Screen showing the Board view, and the true size of one square on it. */
  screen: { w: number; h: number };
  cols: number; rows: number;
  squareMm: number;
  distanceMm: number;
  /** Board centre offset from the optical axis (mm) and in-plane roll (deg). */
  offsetMm?: { x: number; y: number };
  rollDeg?: number;
  cam: SynthCam;
  opts?: SynthOpts;
}

/** Photo of the Board view on a flat screen square-on to the camera (rotated only by roll). */
export function renderBoardPhoto(spec: BoardPhotoSpec): SynthPhoto & { squarePx: number } {
  const { w, h } = spec.screen;
  const layout = layoutBoard(w, h, spec.cols, spec.rows);
  const pxMm = spec.squareMm / layout.squarePx;
  const off = spec.offsetMm ?? { x: 0, y: 0 };
  const co = Math.cos((spec.rollDeg ?? 0) * RAD), si = Math.sin((spec.rollDeg ?? 0) * RAD);
  const outside = spec.opts?.outside ?? 20;
  const Z = spec.distanceMm;
  const photo = render(spec.cam, {}, spec.opts ?? {}, (x, y, z) => {
    if (z <= 1e-6) return outside;
    const X = (x / z) * Z - off.x, Y = (y / z) * Z - off.y;
    const bx = X * co + Y * si, by = -X * si + Y * co;
    const u = bx / pxMm + w / 2, v = by / pxMm + h / 2;
    if (u < 0 || v < 0 || u >= w || v >= h) return outside;
    return boardIsBlack(layout, u, v) ? 0 : 255;
  });
  return { ...photo, squarePx: layout.squarePx };
}
