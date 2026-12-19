// SPDX-License-Identifier: GPL-3.0-only
// Detection of the GGXR corner / centre markers in a photo (pure TypeScript, no OpenCV).
//
// Pipeline: gray -> gaussian smoothing -> several global thresholds between the dark background and the bright
// pattern -> connected bright blobs -> convex hull -> 4 corner quad -> sub-pixel refinement by fitting a straight
// line to the 50 % edge crossing along each side -> perspective-correct sampling of the 7 x 7 cell grid ->
// self-calibrated bit decode (white = border cells, black = darkest inner cells) -> dictionary match with rotation.
// The outer marker corner (the screen corner) is the quad corner that belongs to the matched marker id.
import type { Pt, PhotoImage, ScreenCorners } from './types';
import { downscale, gaussBlur, quantile, sampleBilinear, toGray } from './image';
import { applyH, homography4 } from './homography';
import { MARKER_CELLS, MARKER_NAMES, matchCode, type MarkerName } from './markers';

export interface DetectedMarker {
  id: number;
  name: MarkerName;
  /** Quad in canonical order TL, TR, BR, BL (of the marker, as drawn on the screen), image px. */
  quad: Pt[];
  /** Marker centre (diagonal intersection), image px. */
  centre: Pt;
  /** Bits corrected by the dictionary match (0..2). */
  distance: number;
  /** Mean side length of the marker in the photo, px. */
  sizePx: number;
}

export type DetectResult =
  | { ok: true; corners: ScreenCorners; markers: DetectedMarker[] }
  | { ok: false; reason: string; markers: DetectedMarker[] };

interface Blob { area: number; hull: Pt[]; x0: number; y0: number; x1: number; y1: number }

const cross2 = (o: Pt, a: Pt, b: Pt): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);

function convexHull(pts: Pt[]): Pt[] {
  const p = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const lower: Pt[] = [];
  for (const q of p) { while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  const upper: Pt[] = [];
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

/** Bright blobs (4-connected) of S > t inside the region [rx0, rx1) x [ry0, ry1). */
function findBlobs(S: Float32Array, w: number, rx0: number, ry0: number, rx1: number, ry1: number, t: number, minArea: number, maxArea: number): Blob[] {
  const rw = rx1 - rx0, rh = ry1 - ry0;
  const labels = new Int32Array(rw * rh);
  const parent: number[] = [0];
  const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let y = 0; y < rh; y++) {
    const srow = (y + ry0) * w + rx0;
    for (let x = 0; x < rw; x++) {
      if (!(S[srow + x] > t)) continue;
      const i = y * rw + x;
      const l = x > 0 ? labels[i - 1] : 0, u = y > 0 ? labels[i - rw] : 0;
      if (!l && !u) { labels[i] = parent.length; parent.push(parent.length); }
      else if (l && u) {
        const a = find(l), b = find(u);
        if (a !== b) { if (a < b) parent[b] = a; else parent[a] = b; }
        labels[i] = Math.min(a, b);
      } else labels[i] = l || u;
    }
  }
  const area = new Int32Array(parent.length);
  for (let i = 0; i < labels.length; i++) if (labels[i]) { const r = find(labels[i]); labels[i] = r; area[r]++; }
  const keep = new Map<number, Pt[]>();
  const box = new Map<number, number[]>();
  for (let r = 1; r < parent.length; r++) if (area[r] >= minArea && area[r] <= maxArea) { keep.set(r, []); box.set(r, [1e9, 1e9, -1, -1]); }
  if (!keep.size) return [];
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const l = labels[y * rw + x];
    if (!l) continue;
    const pts = keep.get(l);
    if (!pts) continue;
    const b = box.get(l)!;
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
    const edge = x === 0 || y === 0 || x === rw - 1 || y === rh - 1 || !labels[y * rw + x - 1] || !labels[y * rw + x + 1] || !labels[(y - 1) * rw + x] || !labels[(y + 1) * rw + x];
    if (edge) pts.push({ x: x + rx0 + 0.5, y: y + ry0 + 0.5 });
  }
  const out: Blob[] = [];
  for (const [r, pts] of keep) {
    const b = box.get(r)!;
    out.push({ area: area[r], hull: convexHull(pts), x0: b[0] + rx0, y0: b[1] + ry0, x1: b[2] + rx0 + 1, y1: b[3] + ry0 + 1 });
  }
  return out;
}

/** 4 corners (clockwise on screen, y down) of the quadrilateral that best fits a convex hull; null if not square-like. */
function quadFromHull(blob: Blob): Pt[] | null {
  const hull = blob.hull;
  if (hull.length < 4) return null;
  let cx = 0, cy = 0;
  for (const p of hull) { cx += p.x; cy += p.y; }
  const c = { x: cx / hull.length, y: cy / hull.length };
  let p1 = hull[0], best = -1;
  for (const p of hull) { const d = dist(p, c); if (d > best) { best = d; p1 = p; } }
  let p3 = hull[0]; best = -1;
  for (const p of hull) { const d = dist(p, p1); if (d > best) { best = d; p3 = p; } }
  let p2: Pt | null = null, p4: Pt | null = null, b2 = 0, b4 = 0;
  for (const p of hull) {
    const s = cross2(p1, p3, p);
    if (s > b2) { b2 = s; p2 = p; }
    if (-s > b4) { b4 = -s; p4 = p; }
  }
  if (!p2 || !p4) return null;
  let q = [p1, p2, p3, p4];
  const area2 = (a: Pt[]): number => { let s = 0; for (let i = 0; i < 4; i++) { const u = a[i], v = a[(i + 1) % 4]; s += u.x * v.y - v.x * u.y; } return s; };
  if (area2(q) < 0) q = [p1, p4, p3, p2];
  const a = Math.abs(area2(q)) / 2;
  // convex, sides within 3:1, blob fills a plausible part of the quad (code holes), not too small
  for (let i = 0; i < 4; i++) if (cross2(q[i], q[(i + 1) % 4], q[(i + 2) % 4]) <= 0) return null;
  const sides = q.map((p, i) => dist(p, q[(i + 1) % 4]));
  const mn = Math.min(...sides), mx = Math.max(...sides);
  if (mn < 6 || mx / mn > 3) return null;
  const fill = blob.area / a;
  if (fill < 0.45 || fill > 1.15) return null;
  return q;
}

function fitLine(pts: Pt[]): { m: Pt; d: Pt; rms: number } | null {
  let work = pts;
  for (let pass = 0; pass < 3; pass++) {
    if (work.length < 5) return null;
    let mx = 0, my = 0;
    for (const p of work) { mx += p.x; my += p.y; }
    mx /= work.length; my /= work.length;
    let sxx = 0, sxy = 0, syy = 0;
    for (const p of work) { const dx = p.x - mx, dy = p.y - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const d = { x: Math.cos(th), y: Math.sin(th) };
    const res = work.map((p) => (p.x - mx) * -d.y + (p.y - my) * d.x);
    const rms = Math.sqrt(res.reduce((s, r) => s + r * r, 0) / res.length);
    if (pass === 2) return { m: { x: mx, y: my }, d, rms };
    const lim = Math.max(0.5, 2.2 * rms);
    const next = work.filter((_, i) => Math.abs(res[i]) <= lim);
    if (next.length === work.length) return { m: { x: mx, y: my }, d, rms };
    work = next;
  }
  return null;
}

function intersect(a: { m: Pt; d: Pt }, b: { m: Pt; d: Pt }): Pt | null {
  const den = a.d.x * b.d.y - a.d.y * b.d.x;
  if (Math.abs(den) < 1e-6) return null;
  const t = ((b.m.x - a.m.x) * b.d.y - (b.m.y - a.m.y) * b.d.x) / den;
  return { x: a.m.x + t * a.d.x, y: a.m.y + t * a.d.y };
}

/** Sub-pixel quad: straight-line fits to the 50 % edge crossings on the 4 sides. */
function refineQuad(S: Float32Array, w: number, h: number, q: Pt[]): Pt[] | null {
  const cen = { x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, y: (q[0].y + q[1].y + q[2].y + q[3].y) / 4 };
  const lines: { m: Pt; d: Pt }[] = [];
  const STEP = 0.25, S0 = -4.5, NS = 37;
  const idx = (s: number): number => Math.round((s - S0) / STEP);
  for (let i = 0; i < 4; i++) {
    const A = q[i], B = q[(i + 1) % 4];
    const len = dist(A, B);
    const dir = { x: (B.x - A.x) / len, y: (B.y - A.y) / len };
    let n = { x: -dir.y, y: dir.x };
    if ((cen.x - A.x) * n.x + (cen.y - A.y) * n.y < 0) n = { x: -n.x, y: -n.y };
    const pts: Pt[] = [];
    const count = Math.max(8, Math.min(40, Math.floor(len / 2)));
    const v = new Float32Array(NS);
    for (let k = 0; k < count; k++) {
      const t = 0.2 + (0.6 * (k + 0.5)) / count;
      const bx = A.x + (B.x - A.x) * t, by = A.y + (B.y - A.y) * t;
      for (let j = 0; j < NS; j++) { const s = S0 + j * STEP; v[j] = sampleBilinear(S, w, h, bx + n.x * s, by + n.y * s); }
      let wl = -1e9, dl = 1e9;
      for (let j = idx(-1); j <= idx(3.5); j++) if (v[j] > wl) wl = v[j];
      for (let j = idx(-4.5); j <= idx(-2.5); j++) if (v[j] < dl) dl = v[j];
      if (wl - dl < 12) continue;
      const level = (wl + dl) / 2;
      let j = idx(1.5);
      if (v[j] < level) continue;
      while (j > 0 && v[j] >= level) j--;
      if (v[j] >= level) continue;
      const s = S0 + j * STEP + (STEP * (level - v[j])) / (v[j + 1] - v[j]);
      pts.push({ x: bx + n.x * s, y: by + n.y * s });
    }
    const L = fitLine(pts);
    if (!L || L.rms > 1.2) return null;
    lines.push(L);
  }
  const out: Pt[] = [];
  const size = (dist(q[0], q[1]) + dist(q[1], q[2]) + dist(q[2], q[3]) + dist(q[3], q[0])) / 4;
  for (let i = 0; i < 4; i++) {
    const c = intersect(lines[(i + 3) % 4], lines[i]);
    if (!c || dist(c, q[i]) > Math.max(4, 0.2 * size)) return null;
    out.push(c);
  }
  return out;
}

interface Decoded { id: number; k: number; distance: number }

/** Sample the 7x7 grid of the quad (clockwise from any corner) and decode it. */
function decodeQuad(S: Float32Array, w: number, h: number, Q: Pt[]): Decoded | null {
  const N = MARKER_CELLS;
  const Hm = homography4([{ x: 0, y: 0 }, { x: N, y: 0 }, { x: N, y: N }, { x: 0, y: N }], Q);
  if (!Hm) return null;
  const cell = new Float32Array(N * N);
  const offs = [-0.2, 0, 0.2];
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    let s = 0;
    for (const dy of offs) for (const dx of offs) { const p = applyH(Hm, c + 0.5 + dx, r + 0.5 + dy); s += sampleBilinear(S, w, h, p.x, p.y); }
    cell[r * N + c] = s / 9;
  }
  const border: number[] = [], inner: number[] = [];
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) (r === 0 || c === 0 || r === N - 1 || c === N - 1 ? border : inner).push(cell[r * N + c]);
  const wl = border.reduce((a, b) => a + b, 0) / border.length;
  const sorted = inner.slice().sort((a, b) => a - b);
  const bl = (sorted[0] + sorted[1] + sorted[2] + sorted[3] + sorted[4] + sorted[5]) / 6;
  if (wl - bl < 12) return null;
  const thr = (wl + bl) / 2;
  if (border.filter((v) => v < thr).length > 1) return null;
  let word = 0;
  for (let r = 1; r <= 5; r++) for (let c = 1; c <= 5; c++) if (cell[r * N + c] > thr) word |= 1 << ((r - 1) * 5 + (c - 1));
  const m = matchCode(word >>> 0, 2);
  return m ? { id: m.id, k: m.rotation, distance: m.distance } : null;
}

const SCREEN_CORNER_J = [0, 1, 3, 2]; // marker id -> canonical corner index (TL, TR, BL, BR) in order TL,TR,BR,BL

function diagCentre(c: Pt[]): Pt {
  return intersect({ m: c[0], d: { x: c[2].x - c[0].x, y: c[2].y - c[0].y } }, { m: c[1], d: { x: c[3].x - c[1].x, y: c[3].y - c[1].y } }) ?? c[0];
}

function toMarker(Q: Pt[], d: Decoded): DetectedMarker {
  const canon = [0, 1, 2, 3].map((j) => Q[(j + d.k) % 4]);
  const size = (dist(canon[0], canon[1]) + dist(canon[1], canon[2]) + dist(canon[2], canon[3]) + dist(canon[3], canon[0])) / 4;
  return { id: d.id, name: MARKER_NAMES[d.id], quad: canon, centre: diagCentre(canon), distance: d.distance, sizePx: size };
}

interface Prepared { S: Float32Array; w: number; h: number; f: number }

function prepare(img: PhotoImage): Prepared {
  let g = toGray(img), w = img.width, h = img.height, f = 1;
  if (w > 2000) { f = Math.ceil(w / 1600); const d = downscale(g, w, h, f); g = d.data; w = d.w; h = d.h; }
  return { S: gaussBlur(g, w, h, 1.0), w, h, f };
}

const FRACTIONS = [0.5, 0.35, 0.65, 0.25, 0.8];

interface Cand { quad: Pt[]; dec: Decoded | null }

/** Candidates (refined quad + decode result) from the blobs of one threshold. */
function candidatesAt(S: Float32Array, w: number, h: number, region: [number, number, number, number], t: number, skip?: (q: Pt[]) => boolean, cutAtRegion = false): Cand[] {
  const out: Cand[] = [];
  const blobs = findBlobs(S, w, region[0], region[1], region[2], region[3], t, 60, 0.05 * w * h);
  for (const b of blobs) {
    if (cutAtRegion && ((b.x0 <= region[0] && region[0] > 0) || (b.y0 <= region[1] && region[1] > 0) || (b.x1 >= region[2] && region[2] < w) || (b.y1 >= region[3] && region[3] < h))) continue;
    const q = quadFromHull(b);
    if (!q) continue;
    if (skip && skip(q)) continue;
    const Q = refineQuad(S, w, h, q);
    if (!Q) continue;
    out.push({ quad: Q, dec: decodeQuad(S, w, h, Q) });
  }
  return out;
}

const scalePt = (p: Pt, f: number): Pt => ({ x: p.x * f, y: p.y * f });

/** Find the four screen-corner markers (and the centre marker) in a photo. Never throws on bad images: returns a reason. */
export function detectMarkers(img: PhotoImage): DetectResult {
  if (img.width < 64 || img.height < 64) return { ok: false, reason: 'The image is too small.', markers: [] };
  const { S, w, h, f } = prepare(img);
  const bg = quantile(S, 0.5), hi = quantile(S, 0.997);
  if (hi - bg < 25) return { ok: false, reason: 'No bright pattern found: the photo is too dark, too flat or empty. Put the glasses test pattern in view and expose for the white markers.', markers: [] };
  const found = new Map<number, DetectedMarker>();
  let squares = 0;
  const done: DetectedMarker[] = [];
  const skip = (q: Pt[]): boolean => {
    const c = diagCentre(q);
    return done.some((m) => dist(m.centre, c) < 0.4 * m.sizePx);
  };
  for (const fr of FRACTIONS) {
    const cands = candidatesAt(S, w, h, [0, 0, w, h], bg + fr * (hi - bg), skip);
    squares += cands.length;
    for (const c of cands) {
      if (!c.dec) continue;
      const m = toMarker(c.quad, c.dec);
      const prev = found.get(m.id);
      if (!prev || m.distance < prev.distance) found.set(m.id, m);
      if (!done.includes(m)) done.push(m);
    }
    if ([0, 1, 2, 3].every((i) => found.has(i))) break;
  }
  const markers = [...found.values()].sort((a, b) => a.id - b.id).map((m) => ({ ...m, quad: m.quad.map((p) => scalePt(p, f)), centre: scalePt(m.centre, f), sizePx: m.sizePx * f }));
  const names = markers.filter((m) => m.id < 4).map((m) => m.name);
  const missing = MARKER_NAMES.slice(0, 4).filter((n) => !names.includes(n));
  if (missing.length) {
    const reason = !markers.length
      ? (squares ? `Found ${squares} bright square shape(s) but none matched the GGXR marker code. The photo may be mirrored, out of focus, or the markers too small (each should be at least about 25 px wide).` : 'No marker-like bright squares found. Make sure the whole pattern is in the photo, in focus, and not washed out.')
      : `Found marker(s) ${names.join(', ')} but not ${missing.join(', ')}. All four screen corners must be visible and sharp.`;
    return { ok: false, reason, markers };
  }
  const get = (id: number): DetectedMarker => markers.find((m) => m.id === id)!;
  const corner = (id: number): Pt => get(id).quad[SCREEN_CORNER_J[id]];
  const corners: ScreenCorners = { tl: corner(0), tr: corner(1), bl: corner(2), br: corner(3) };
  const poly = [corners.tl, corners.tr, corners.br, corners.bl];
  for (let i = 0; i < 4; i++) {
    if (cross2(poly[i], poly[(i + 1) % 4], poly[(i + 2) % 4]) <= 0) return { ok: false, reason: 'The four corner markers are not in a consistent order (mirrored photo or wrong pattern).', markers };
  }
  const c = markers.find((m) => m.id === 4);
  if (c) corners.centre = c.centre;
  return { ok: true, corners, markers };
}

export interface RefineResult { x: number; y: number; snapped: boolean; movedPx: number; marker?: MarkerName }

const prepCache = new WeakMap<object, Prepared>();

/**
 * Snap a clicked point to the nearest marker corner of the pattern (used by the manual click-to-place path).
 * `expect` names the screen corner the user meant; when the marker there decodes, its exact outer corner is returned.
 * Otherwise the nearest corner of any bright square within `maxSnapPx` is used. If nothing is found the input comes back
 * unchanged with snapped = false.
 */
export function refineCorner(img: PhotoImage, approx: Pt, opts: { expect?: 'tl' | 'tr' | 'bl' | 'br'; radiusPx?: number; maxSnapPx?: number } = {}): RefineResult {
  let P = prepCache.get(img);
  if (!P) { P = prepare(img); prepCache.set(img, P); }
  const { S, w, h, f } = P;
  const ax = approx.x / f, ay = approx.y / f;
  const r = (opts.radiusPx ?? Math.max(48, 0.07 * Math.min(img.width, img.height))) / f;
  const region: [number, number, number, number] = [Math.max(0, Math.floor(ax - r)), Math.max(0, Math.floor(ay - r)), Math.min(w, Math.ceil(ax + r)), Math.min(h, Math.ceil(ay + r))];
  if (region[2] - region[0] < 16 || region[3] - region[1] < 16) return { x: approx.x, y: approx.y, snapped: false, movedPx: 0 };
  let lo = 1e9, hi = -1e9;
  for (let y = region[1]; y < region[3]; y++) for (let x = region[0]; x < region[2]; x++) { const v = S[y * w + x]; if (v < lo) lo = v; if (v > hi) hi = v; }
  const maxSnap = (opts.maxSnapPx ?? r * f) / f;
  const want = opts.expect ? { tl: 0, tr: 1, bl: 2, br: 3 }[opts.expect] : -1;
  let best: { p: Pt; d: number; name?: MarkerName } | null = null;
  if (hi - lo >= 25) {
    for (const fr of [0.5, 0.35, 0.65]) {
      for (const c of candidatesAt(S, w, h, region, lo + fr * (hi - lo), undefined, true)) {
        if (c.dec && want >= 0 && c.dec.id === want) {
          const m = toMarker(c.quad, c.dec);
          const p = m.quad[SCREEN_CORNER_J[want]];
          const d = dist(p, { x: ax, y: ay });
          if (d <= maxSnap && (!best || d < best.d || best.name === undefined)) best = { p, d, name: m.name };
        } else if (!best || best.name === undefined) {
          for (const p of c.quad) {
            const d = dist(p, { x: ax, y: ay });
            if (d <= maxSnap && (!best || d < best.d)) best = { p, d };
          }
        }
      }
      if (best?.name) break;
    }
  }
  if (!best) return { x: approx.x, y: approx.y, snapped: false, movedPx: 0 };
  const out = scalePt(best.p, f);
  return { x: out.x, y: out.y, snapped: true, movedPx: dist(out, approx), marker: best.name };
}
