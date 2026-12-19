// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { detectMarkers, refineCorner } from './detect';
import { measureFov } from './measure';
import { renderMarkerPhoto, type MarkerPhotoSpec, type SynthOpts, type SynthPose } from './synth';
import type { Pt, ScreenCorners } from './types';
import { MARKER_CODES, popcount, rotateCode } from './markers';

const DEG = 180 / Math.PI;
const CW = 1440, CH = 810;

/** Camera whose view shows the screen across `frac` of the photo width. */
function camFor(hFovDeg: number, k1 = 0, frac = 0.72, w = CW, h = CH) {
  return { width: w, height: h, focalPx: (frac * w) / (2 * Math.tan((hFovDeg / 2) / DEG)), k1 };
}

interface Case { name: string; screen: { w: number; h: number; hFovDeg: number }; k1?: number; pose?: SynthPose; tilt?: SynthPose; opts?: SynthOpts; frac?: number }

const SCREEN = { w: 1920, h: 1080, hFovDeg: 46 };
const CASES: Case[] = [
  { name: 'baseline', screen: SCREEN },
  { name: 'screen yaw 15', screen: SCREEN, tilt: { yawDeg: 15 } },
  { name: 'screen pitch -15 yaw -10', screen: SCREEN, tilt: { yawDeg: -10, pitchDeg: -15 } },
  { name: 'roll 10', screen: SCREEN, pose: { rollDeg: 10 } },
  { name: 'roll -10 + tilt 8', screen: SCREEN, pose: { rollDeg: -10, yawDeg: 2 }, tilt: { yawDeg: 8 } },
  { name: 'blur 1.5', screen: SCREEN, opts: { blurSigma: 1.5 } },
  { name: 'noise 8 + blur 1.2', screen: SCREEN, opts: { noiseSigma: 8, blurSigma: 1.2 } },
  { name: 'vignette 0.45', screen: SCREEN, opts: { vignette: 0.45, blurSigma: 1 } },
  { name: 'exposure 0.7', screen: SCREEN, opts: { exposure: 0.7, blackLevel: 8, blurSigma: 1 } },
  { name: 'exposure 1.3', screen: SCREEN, opts: { exposure: 1.3, blurSigma: 1 } },
  { name: 'k1 +0.2', screen: SCREEN, k1: 0.2, opts: { blurSigma: 1 } },
  { name: 'k1 -0.2', screen: SCREEN, k1: -0.2, opts: { blurSigma: 1 } },
  { name: '1920x1200 H 60', screen: { w: 1920, h: 1200, hFovDeg: 60 }, tilt: { yawDeg: 6 } },
  { name: '3840x2160 H 36', screen: { w: 3840, h: 2160, hFovDeg: 36 }, tilt: { pitchDeg: 8 } },
  { name: '1920x1080 H 90', screen: { w: 1920, h: 1080, hFovDeg: 90 } },
  { name: 'small in frame 60%', screen: SCREEN, frac: 0.6, tilt: { yawDeg: 10 }, opts: { blurSigma: 1.5, noiseSigma: 6 } },
  { name: 'everything', screen: SCREEN, k1: -0.1, pose: { rollDeg: 8, yawDeg: -2 }, tilt: { yawDeg: 12, pitchDeg: -9 }, opts: { blurSigma: 1.5, noiseSigma: 5, vignette: 0.3, exposure: 1.2 } },
];


describe('marker dictionary', () => {
  it('has distinct, rotation-asymmetric codes with enough Hamming distance', () => {
    const words: number[] = [];
    for (const c of MARKER_CODES) {
      expect(popcount(c)).toBeGreaterThanOrEqual(9);
      expect(popcount(c)).toBeLessThanOrEqual(16);
      let r = c;
      for (let k = 0; k < 4; k++) { words.push(r); r = rotateCode(r); }
      expect(r).toBe(c);
    }
    for (let i = 0; i < words.length; i++) for (let j = i + 1; j < words.length; j++) expect(popcount((words[i] ^ words[j]) >>> 0)).toBeGreaterThanOrEqual(8);
  });
});

describe('detectMarkers + measureFov on synthetic photos', () => {
  for (const c of CASES) {
    it(`${c.name}: H and V within 0.5 deg of truth`, () => {
      const spec: MarkerPhotoSpec = { screen: c.screen, cam: camFor(c.screen.hFovDeg, c.k1 ?? 0, c.frac), pose: c.pose, screenTilt: c.tilt, opts: { seed: 7, ...c.opts } };
      const photo = renderMarkerPhoto(spec);
      const det = detectMarkers(photo.image);
      if (!det.ok) throw new Error(`${c.name}: ${det.reason}`);
      // corners vs ground truth in px
      for (const k of ['tl', 'tr', 'bl', 'br'] as const) {
        const e = Math.hypot(det.corners[k].x - photo.truth.corners[k].x, det.corners[k].y - photo.truth.corners[k].y);
        expect(e, `${c.name} corner ${k} error px`).toBeLessThan(1.5);
      }
      const r = measureFov(photo.profile, det.corners, { w: c.screen.w, h: c.screen.h });
      const eh = Math.abs(r.hDeg - photo.truth.hDeg), ev = Math.abs(r.vDeg - photo.truth.vDeg);
      console.log(`${c.name.padEnd(24)} H ${r.hDeg.toFixed(3)} (true ${photo.truth.hDeg.toFixed(3)}, err ${eh.toFixed(3)})  V ${r.vDeg.toFixed(3)} (err ${ev.toFixed(3)})  centre residual ${r.residualDeg?.toFixed(3)}  PPD ${r.ppd.toFixed(1)}`);
      expect(eh).toBeLessThan(0.5);
      expect(ev).toBeLessThan(0.5);
      expect(r.method).toBe('B');
      expect(r.perEdgeDeg!.left + r.perEdgeDeg!.right).toBeCloseTo(r.hDeg, 6);
      expect(r.perEdgeDeg!.top + r.perEdgeDeg!.bottom).toBeCloseTo(r.vDeg, 6);
      expect(r.ppd).toBeCloseTo(c.screen.w / r.hDeg, 9);
      expect(r.residualDeg!).toBeLessThan(0.3);
    }, 60000);
  }

  it('manual corners (true + 1 px noise) agree with auto within 0.2 deg, and refineCorner snaps clicks', () => {
    const screen = SCREEN;
    const photo = renderMarkerPhoto({ screen, cam: camFor(46), pose: { rollDeg: -4 }, screenTilt: { yawDeg: 9, pitchDeg: 5 }, opts: { blurSigma: 1.2, noiseSigma: 4, seed: 3 } });
    const det = detectMarkers(photo.image);
    if (!det.ok) throw new Error(det.reason);
    const auto = measureFov(photo.profile, det.corners, { w: screen.w, h: screen.h });
    let seed = 11;
    const rnd = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; };
    const noisy = (p: Pt): Pt => ({ x: p.x + rnd(), y: p.y + rnd() });
    const t = photo.truth.corners;
    const manual: ScreenCorners = { tl: noisy(t.tl), tr: noisy(t.tr), bl: noisy(t.bl), br: noisy(t.br) };
    const m = measureFov(photo.profile, manual, { w: screen.w, h: screen.h });
    console.log(`manual vs auto: dH ${Math.abs(m.hDeg - auto.hDeg).toFixed(3)} dV ${Math.abs(m.vDeg - auto.vDeg).toFixed(3)}`);
    expect(Math.abs(m.hDeg - auto.hDeg)).toBeLessThan(0.2);
    expect(Math.abs(m.vDeg - auto.vDeg)).toBeLessThan(0.2);
    // clicks 12 px off snap onto the marker corners
    const names = ['tl', 'tr', 'bl', 'br'] as const;
    const snapped = names.map((n) => {
      const click = { x: det.corners[n].x + (n.includes('l') ? 10 : -10), y: det.corners[n].y + (n.startsWith('t') ? 8 : -8) };
      return refineCorner(photo.image, click, { expect: n });
    });
    snapped.forEach((s, i) => {
      expect(s.snapped).toBe(true);
      expect(Math.hypot(s.x - det.corners[names[i]].x, s.y - det.corners[names[i]].y)).toBeLessThan(0.3);
    });
    const unexpected = refineCorner(photo.image, { x: det.corners.tl.x + 6, y: det.corners.tl.y + 5 });
    expect(unexpected.snapped).toBe(true);
    expect(Math.hypot(unexpected.x - det.corners.tl.x, unexpected.y - det.corners.tl.y)).toBeLessThan(1);
    const clicked: ScreenCorners = { tl: snapped[0], tr: snapped[1], bl: snapped[2], br: snapped[3] };
    const viaClicks = measureFov(photo.profile, clicked, { w: screen.w, h: screen.h });
    expect(Math.abs(viaClicks.hDeg - auto.hDeg)).toBeLessThan(0.01);
    expect(refineCorner(photo.image, { x: CW / 2, y: CH / 2 }, { radiusPx: 20 }).snapped).toBe(false);
  }, 60000);

  it('reports a reason when there are no markers', () => {
    const w = 800, h = 600, data = new Uint8ClampedArray(w * h);
    let s = 5;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      data[y * w + x] = 40 + (x / w) * 60 + ((s >>> 24) / 255) * 20 + (Math.abs(x - 300) < 40 && Math.abs(y - 200) < 40 ? 150 : 0);
    }
    const res = detectMarkers({ width: w, height: h, data });
    expect(res.ok).toBe(false);
    if (!res.ok) { expect(res.reason.length).toBeGreaterThan(20); console.log('no-marker reason:', res.reason); }
    const black = detectMarkers({ width: w, height: h, data: new Uint8ClampedArray(w * h) });
    expect(black.ok).toBe(false);
    expect(detectMarkers({ width: 10, height: 10, data: new Uint8ClampedArray(100) }).ok).toBe(false);
  });

  it('reports which markers are missing when a corner is cut off', () => {
    const photo = renderMarkerPhoto({ screen: SCREEN, cam: camFor(46), opts: { blurSigma: 1 } });
    const { width: w, height: h, data } = photo.image;
    const cut = data.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x > photo.truth.corners.br.x - 80 && y > photo.truth.corners.br.y - 80) cut[y * w + x] = 0;
    const res = detectMarkers({ width: w, height: h, data: cut });
    expect(res.ok).toBe(false);
    if (!res.ok) { expect(res.reason).toContain('BR'); expect(res.markers.length).toBeGreaterThanOrEqual(3); }
  });

  it('accepts RGBA input and mirrored photos fail cleanly', () => {
    const photo = renderMarkerPhoto({ screen: SCREEN, cam: camFor(46), opts: { blurSigma: 1 } });
    const { width: w, height: h, data } = photo.image;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const mir = new Uint8ClampedArray(w * h);
    for (let i = 0; i < w * h; i++) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = data[i]; rgba[i * 4 + 3] = 255; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) mir[y * w + x] = data[y * w + (w - 1 - x)];
    expect(detectMarkers({ width: w, height: h, data: rgba }).ok).toBe(true);
    expect(detectMarkers({ width: w, height: h, data: mir }).ok).toBe(false);
  });
});

