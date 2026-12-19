// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { renderBoardPhoto, renderMarkerPhoto } from '../fov/synth';
import {
  boardSquarePx, calibrateFromPhoto, checkCalibrateInput, cornersLookValid, decodeScale, detectScreen, measureFromCorners, parseProfiles,
  profileForPhoto, snapCorner, upsertProfile,
} from './fovphoto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import os from 'node:os';
import path from 'node:path';

const DEG = 180 / Math.PI;
const W = 1440, H = 810, F = 1300, K1 = -0.1;
const COLS = 9, ROWS = 6, SQ = 33;

function board() {
  const Z = (F * (COLS + 1) * SQ) / (0.78 * W);
  return { Z, photo: renderBoardPhoto({ screen: { w: 1920, h: 1080 }, cols: COLS, rows: ROWS, squareMm: SQ, distanceMm: Z, cam: { width: W, height: H, focalPx: F, k1: K1 }, opts: { seed: 3, blurSigma: 1, noiseSigma: 3 } }) };
}

describe('camera calibration through the dialog code path', () => {
  const { Z, photo } = board();
  const input = { cols: COLS, rows: ROWS, squareMm: SQ, distanceMm: Z, name: 'Test cam wide' };

  it('calibrates a synthesized board photo (focal within 1 %)', () => {
    // Write the photo to a temp PNG, as the QA step does (PNG encode is done by pngjs in the Node-only script too).
    const r = calibrateFromPhoto(photo.image, input);
    if (!r.ok) throw new Error(r.reason);
    expect(Math.abs(r.profile.focalPx / F - 1)).toBeLessThan(0.01);
    expect(Math.abs(r.profile.k1 - K1)).toBeLessThan(0.03);
    expect(r.profile.residualPx).toBeLessThan(0.6);
    expect(r.profile.name).toBe('Test cam wide');
    expect(r.hFovDeg).toBeCloseTo(2 * Math.atan(W / 2 / F) * DEG, 0);
    expect(r.corners).toHaveLength(COLS * ROWS);
  });

  it('measures a marker photo with that profile within 0.5 deg', () => {
    const cal = calibrateFromPhoto(photo.image, input);
    if (!cal.ok) throw new Error(cal.reason);
    const trueH = 2 * Math.atan((0.66 * W) / (2 * F)) * DEG;
    const mk = renderMarkerPhoto({ screen: { w: 1920, h: 1080, hFovDeg: trueH }, cam: { width: W, height: H, focalPx: F, k1: K1 }, screenTilt: { yawDeg: 6 }, opts: { blurSigma: 1, seed: 2 } });
    const det = detectScreen(mk.image);
    if (!det.ok) throw new Error(det.reason);
    expect(cornersLookValid(det.corners, W, H)).toBeNull();
    const res = measureFromCorners(cal.profile, det.corners, { w: 1920, h: 1080 });
    expect(res.method).toBe('B');
    expect(Math.abs(res.hDeg - mk.truth.hDeg)).toBeLessThan(0.5);
    expect(Math.abs(res.vDeg - mk.truth.vDeg)).toBeLessThan(0.5);
    expect(res.ppd).toBeCloseTo(1920 / res.hDeg, 6);
    expect(res.cameraProfile).toBe('Test cam wide');
    // a dragged corner snaps back onto the marker corner
    const off = { x: det.corners.tl.x + 4, y: det.corners.tl.y + 3 };
    const snapped = snapCorner(mk.image, off, 'tl');
    expect(Math.hypot(snapped.x - det.corners.tl.x, snapped.y - det.corners.tl.y)).toBeLessThan(1.5);
  });

  it('goes through a temp PNG file: write, read back, calibrate', () => {
    const dir = path.join(os.tmpdir(), 'ggxr-fov-qa');
    mkdirSync(dir, { recursive: true });
    const g = photo.image.data;
    const stride = g.length === W * H ? 1 : 4;
    const png = new PNG({ width: W, height: H });
    for (let i = 0; i < W * H; i++) { const v = g[i * stride]; png.data[i * 4] = v; png.data[i * 4 + 1] = v; png.data[i * 4 + 2] = v; png.data[i * 4 + 3] = 255; }
    const file = path.join(dir, 'board.png');
    writeFileSync(file, PNG.sync.write(png));
    const back = PNG.sync.read(readFileSync(file));
    const r = calibrateFromPhoto({ width: back.width, height: back.height, data: new Uint8ClampedArray(back.data) }, input);
    if (!r.ok) throw new Error(r.reason);
    expect(Math.abs(r.profile.focalPx / F - 1)).toBeLessThan(0.01);
    expect(boardSquarePx(1920, 1080, COLS, ROWS)).toBeGreaterThan(10);
  });

  it('reports plain reasons for failures', () => {
    expect(checkCalibrateInput({ ...input, name: '' })).toMatch(/name/);
    expect(checkCalibrateInput({ ...input, squareMm: 0 })).toMatch(/square/);
    expect(checkCalibrateInput({ ...input, distanceMm: 5 })).toMatch(/distance/);
    expect(checkCalibrateInput(input)).toBeNull();
    const blank = { width: 400, height: 300, data: new Uint8ClampedArray(400 * 300).fill(120) };
    const r = calibrateFromPhoto(blank, input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.length).toBeGreaterThan(10);
    const none = detectScreen(blank);
    expect(none.ok).toBe(false);
  });
});

describe('profiles', () => {
  const p = { name: 'A', imageW: 1440, imageH: 810, cx: 720, cy: 405, focalPx: 1300, k1: -0.1, residualPx: 0.2 };
  it('scales a profile to a photo of the same aspect, refuses others', () => {
    const same = profileForPhoto(p, 1440, 810);
    expect(same.ok && !same.scaled).toBe(true);
    const half = profileForPhoto(p, 720, 405);
    expect(half.ok && half.scaled && half.profile.focalPx === 650 && half.profile.cx === 360).toBe(true);
    const sq = profileForPhoto(p, 1000, 1000);
    expect(sq.ok).toBe(false);
  });
  it('validates stored profiles', () => {
    expect(parseProfiles(JSON.stringify([p, { ...p, focalPx: -1 }, { nope: 1 }, p]))).toEqual([p]);
    expect(parseProfiles('x')).toEqual([]);
    expect(upsertProfile([p], { ...p, focalPx: 1400 })).toEqual([{ ...p, focalPx: 1400 }]);
    expect(upsertProfile([p], { ...p, name: 'B' })).toHaveLength(2);
  });
  it('limits decoded size', () => {
    expect(decodeScale(4000, 3000)).toBe(1);
    expect(decodeScale(12000, 9000)).toBeLessThan(0.7);
  });
});
