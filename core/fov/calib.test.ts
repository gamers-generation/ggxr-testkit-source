// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { detectCheckerboard } from './checker';
import { calibrateCamera, cameraHFovDeg, degPerPixel, pixelToAngle, undistortNormalized, distortToPixel } from './camera';
import { detectMarkers } from './detect';
import { measureFov } from './measure';
import { renderBoardPhoto, renderMarkerPhoto, type SynthOpts } from './synth';

const DEG = 180 / Math.PI;
const W = 1440, H = 810;
const COLS = 9, ROWS = 6, SQ_MM = 33;

interface Cam { name: string; f: number; k1: number; roll?: number; off?: { x: number; y: number }; opts?: SynthOpts; fill?: number }
const CAMS: Cam[] = [
  { name: 'f1100 k1 -0.2', f: 1100, k1: -0.2, opts: { blurSigma: 1, noiseSigma: 3 } },
  { name: 'f1500 k1 +0.2', f: 1500, k1: 0.2, opts: { blurSigma: 1, noiseSigma: 3 } },
  { name: 'f2000 k1 0', f: 2000, k1: 0, roll: 3, off: { x: 12, y: -8 }, opts: { blurSigma: 1.2 } },
  { name: 'f1300 k1 -0.1 rolled 12, vignette', f: 1300, k1: -0.1, roll: 12, off: { x: -15, y: 10 }, opts: { vignette: 0.4, blurSigma: 1.3, noiseSigma: 4, exposure: 0.8 } },
  { name: 'f1600 k1 0.15 rolled 90', f: 1600, k1: 0.15, roll: 90, opts: { blurSigma: 1 }, fill: 0.85 },
];

function boardPhoto(c: Cam) {
  const boardWmm = (COLS + 1) * SQ_MM;
  const rolled90 = Math.abs((c.roll ?? 0) % 180) === 90;
  const Z = rolled90 ? (c.f * boardWmm) / ((c.fill ?? 0.8) * H) : (c.f * boardWmm) / ((c.fill ?? 0.78) * W);
  return { Z, photo: renderBoardPhoto({ screen: { w: 1920, h: 1080 }, cols: COLS, rows: ROWS, squareMm: SQ_MM, distanceMm: Z, rollDeg: c.roll, offsetMm: c.off, cam: { width: W, height: H, focalPx: c.f, k1: c.k1 }, opts: { seed: 5, ...c.opts } }) };
}

describe('camera model', () => {
  it('distort / undistort round-trip and angle conversion', () => {
    const p = { imageW: 1000, imageH: 800, cx: 500, cy: 400, focalPx: 800, k1: -0.2, residualPx: 0 };
    for (const [xu, yu] of [[0.3, -0.2], [-0.6, 0.4], [0, 0]]) {
      const px = distortToPixel(p, xu, yu);
      const u = undistortNormalized(p, px.x, px.y);
      expect(u.x).toBeCloseTo(xu, 7);
      expect(u.y).toBeCloseTo(yu, 7);
    }
    const a = pixelToAngle({ ...p, k1: 0 }, 500 + 800, 400);
    expect(a.azimuthDeg).toBeCloseTo(45, 9);
    expect(a.elevationDeg).toBeCloseTo(0, 9);
    expect(pixelToAngle({ ...p, k1: 0 }, 500, 400 - 800).elevationDeg).toBeCloseTo(45, 9);
    expect(degPerPixel({ ...p, k1: 0 })).toBeCloseTo(Math.atan(1 / 800) * DEG, 12);
    expect(cameraHFovDeg({ ...p, k1: 0 })).toBeCloseTo(2 * Math.atan(500 / 800) * DEG, 9);
  });
});

describe('checkerboard detection and camera calibration', () => {
  for (const c of CAMS) {
    it(`${c.name}: focal within 1 %, k1 close, then FOV from a marker photo within 0.5 deg`, () => {
      const { Z, photo } = boardPhoto(c);
      const det = detectCheckerboard(photo.image, COLS, ROWS);
      if (!det.ok) throw new Error(det.reason);
      expect(det.corners).toHaveLength(COLS * ROWS);
      const prof = calibrateCamera(det.corners, { cols: COLS, rows: ROWS, squareMm: SQ_MM, distanceMm: Z }, { w: W, h: H }, 'test');
      const ferr = Math.abs(prof.focalPx / c.f - 1) * 100;
      console.log(`${c.name.padEnd(36)} f ${prof.focalPx.toFixed(1)} (true ${c.f}, err ${ferr.toFixed(3)} %)  k1 ${prof.k1.toFixed(4)} (true ${c.k1})  residual ${prof.residualPx.toFixed(3)} px`);
      expect(ferr).toBeLessThan(1);
      expect(Math.abs(prof.k1 - c.k1)).toBeLessThan(0.03);
      expect(prof.residualPx).toBeLessThan(0.6);
      // use the calibrated profile on a marker photo of the same camera
      const mk = renderMarkerPhoto({ screen: { w: 1920, h: 1080, hFovDeg: 2 * Math.atan((0.66 * W) / (2 * c.f)) * DEG }, cam: { width: W, height: H, focalPx: c.f, k1: c.k1 }, screenTilt: { yawDeg: 7, pitchDeg: -4 }, opts: { blurSigma: 1, seed: 2 } });
      const m = detectMarkers(mk.image);
      if (!m.ok) throw new Error(m.reason);
      const r = measureFov(prof, m.corners, { w: 1920, h: 1080 });
      console.log(`   -> H ${r.hDeg.toFixed(3)} (true ${mk.truth.hDeg.toFixed(3)})  V ${r.vDeg.toFixed(3)} (true ${mk.truth.vDeg.toFixed(3)})`);
      expect(Math.abs(r.hDeg - mk.truth.hDeg)).toBeLessThan(0.5);
      expect(Math.abs(r.vDeg - mk.truth.vDeg)).toBeLessThan(0.5);
    }, 60000);
  }

  it('corners come out sub-pixel accurate against the known board geometry', () => {
    const c = CAMS[0];
    const { Z, photo } = boardPhoto(c);
    const det = detectCheckerboard(photo.image, COLS, ROWS);
    if (!det.ok) throw new Error(det.reason);
    const prof = calibrateCamera(det.corners, { cols: COLS, rows: ROWS, squareMm: SQ_MM, distanceMm: Z }, { w: W, h: H });
    expect(prof.residualPx).toBeLessThan(0.35);
  }, 30000);

  it('fails cleanly with a reason when there is no board', () => {
    const w = 640, h = 480, data = new Uint8ClampedArray(w * h);
    let s = 9;
    for (let i = 0; i < data.length; i++) { s = (s * 1664525 + 1013904223) >>> 0; data[i] = 100 + (s >>> 28); }
    const r = detectCheckerboard({ width: w, height: h, data }, COLS, ROWS);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('checkerboard');
    expect(() => calibrateCamera([], { cols: 9, rows: 6, squareMm: 30, distanceMm: 500 }, { w: 100, h: 100 })).toThrow();
  });
});
