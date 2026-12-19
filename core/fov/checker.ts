// SPDX-License-Identifier: GPL-3.0-only
// Checkerboard inner-corner detection with sub-pixel refinement (pure TypeScript).
//
// 1. Saddle detector: -det(Hessian) of the gaussian-smoothed image is large at X-corners and ~0 on straight edges.
//    Tried at several smoothing scales (the square size in the photo is unknown) until a lattice assembles.
// 2. Lattice assembly: nearest-neighbour spacing and the dominant 90-degree-periodic orientation give two lattice
//    axes; a flood fill from a central seed labels every corner with integer (i, j); a full cols x rows window
//    (either way round) with the strongest corners is selected. The board may be rotated by any angle.
// 3. Sub-pixel refinement: gradient-orthogonality (cornerSubPix style) at full resolution.
// Output order: row-major, i along the board's columns (x), j along its rows (y); right-handed (not mirrored).
import type { Pt, PhotoImage } from './types';
import { downscale, gaussBlur, toGray } from './image';

export type CheckerResult = { ok: true; corners: Pt[]; spacingPx: number } | { ok: false; reason: string };

interface Cand { x: number; y: number; s: number }

function saddleCandidates(g: Float32Array, w: number, h: number, sigma: number): Cand[] {
  const B = gaussBlur(g, w, h, sigma);
  const score = new Float32Array(w * h);
  let max = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const ixx = B[i + 1] + B[i - 1] - 2 * B[i], iyy = B[i + w] + B[i - w] - 2 * B[i];
    const ixy = (B[i + w + 1] - B[i + w - 1] - B[i - w + 1] + B[i - w - 1]) / 4;
    const s = -(ixx * iyy - ixy * ixy);
    if (s > 0) { score[i] = s; if (s > max) max = s; }
  }
  if (max <= 0) return [];
  const thr = 0.1 * max;
  const rr = Math.max(3, Math.round(2 * sigma));
  const out: Cand[] = [];
  for (let y = rr; y < h - rr; y++) for (let x = rr; x < w - rr; x++) {
    const v = score[y * w + x];
    if (v < thr) continue;
    let isMax = true;
    for (let dy = -rr; dy <= rr && isMax; dy++) for (let dx = -rr; dx <= rr; dx++) {
      const u = score[(y + dy) * w + x + dx];
      if (u > v || (u === v && (dy < 0 || (dy === 0 && dx < 0)))) { isMax = false; break; }
    }
    if (isMax) out.push({ x: x + 0.5, y: y + 0.5, s: v });
  }
  out.sort((a, b) => b.s - a.s);
  return out.slice(0, 700);
}


function assemble(c: Cand[], cols: number, rows: number): { grid: Cand[]; spacing: number } | { fail: string } {
  const N = cols * rows;
  if (c.length < N) return { fail: `only ${c.length} corner candidates` };
  // nearest neighbour spacing
  const nn: number[] = [];
  for (let i = 0; i < c.length; i++) {
    let m = 1e18;
    for (let j = 0; j < c.length; j++) if (j !== i) { const d = (c[i].x - c[j].x) ** 2 + (c[i].y - c[j].y) ** 2; if (d < m) m = d; }
    nn.push(Math.sqrt(m));
  }
  const sorted = nn.slice().sort((a, b) => a - b);
  const d = sorted[sorted.length >> 1];
  // dominant orientation modulo 90 degrees
  let sc = 0, ss = 0;
  for (let i = 0; i < c.length; i++) for (let j = 0; j < c.length; j++) {
    if (i === j) continue;
    const dx = c[j].x - c[i].x, dy = c[j].y - c[i].y;
    if (Math.hypot(dx, dy) > 1.3 * d) continue;
    const th = Math.atan2(dy, dx);
    sc += Math.cos(4 * th); ss += Math.sin(4 * th);
  }
  const th0 = Math.atan2(ss, sc) / 4;
  const a = { x: d * Math.cos(th0), y: d * Math.sin(th0) };
  const b = { x: -d * Math.sin(th0), y: d * Math.cos(th0) };
  // seed: strongest-N centroid
  const top = c.slice(0, N);
  const mx = top.reduce((s, p) => s + p.x, 0) / top.length, my = top.reduce((s, p) => s + p.y, 0) / top.length;
  let seed = 0, sd = 1e18;
  c.forEach((p, i) => { const q = (p.x - mx) ** 2 + (p.y - my) ** 2; if (q < sd) { sd = q; seed = i; } });
  // spatial hash
  const cs = d * 0.5;
  const hash = new Map<string, number[]>();
  const key = (x: number, y: number): string => `${Math.floor(x / cs)},${Math.floor(y / cs)}`;
  c.forEach((p, i) => { const k = key(p.x, p.y); const l = hash.get(k); if (l) l.push(i); else hash.set(k, [i]); });
  const near = (x: number, y: number, tol: number, used: Set<number>): number => {
    let best = -1, bd = tol * tol;
    const r = Math.ceil(tol / cs);
    const kx = Math.floor(x / cs), ky = Math.floor(y / cs);
    for (let j = ky - r; j <= ky + r; j++) for (let i = kx - r; i <= kx + r; i++) {
      for (const idx of hash.get(`${i},${j}`) ?? []) {
        if (used.has(idx)) continue;
        const q = (c[idx].x - x) ** 2 + (c[idx].y - y) ** 2;
        if (q < bd) { bd = q; best = idx; }
      }
    }
    return best;
  };
  const grid = new Map<string, number>();
  const used = new Set<number>([seed]);
  grid.set('0,0', seed);
  const queue: [number, number][] = [[0, 0]];
  const dirs: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (queue.length) {
    const [i, j] = queue.shift()!;
    const p = c[grid.get(`${i},${j}`)!];
    for (const [di, dj] of dirs) {
      const k = `${i + di},${j + dj}`;
      if (grid.has(k)) continue;
      const prev = grid.get(`${i - di},${j - dj}`);
      let vx = di * a.x + dj * b.x, vy = di * a.y + dj * b.y;
      if (prev !== undefined) { vx = p.x - c[prev].x; vy = p.y - c[prev].y; }
      const f = near(p.x + vx, p.y + vy, 0.3 * d, used);
      if (f < 0) continue;
      grid.set(k, f); used.add(f); queue.push([i + di, j + dj]);
    }
  }
  let i0 = 1e9, i1 = -1e9, j0 = 1e9, j1 = -1e9;
  for (const k of grid.keys()) { const [i, j] = k.split(',').map(Number); i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j); }
  let bestS = -1;
  let bestGrid: Cand[] | null = null;
  for (const [W, H, swapped] of [[cols, rows, false], [rows, cols, true]] as [number, number, boolean][]) {
    for (let oj = j0; oj + H - 1 <= j1; oj++) for (let oi = i0; oi + W - 1 <= i1; oi++) {
      let s = 0, ok = true;
      for (let j = 0; j < H && ok; j++) for (let i = 0; i < W; i++) {
        const idx = grid.get(`${oi + i},${oj + j}`);
        if (idx === undefined) { ok = false; break; }
        s += c[idx].s;
      }
      if (!ok || s <= bestS) continue;
      bestS = s;
      const out: Cand[] = [];
      for (let v = 0; v < rows; v++) for (let u = 0; u < cols; u++) {
        // not swapped: board (u, v) = lattice (u, v). swapped: board x = lattice j, board y = reversed lattice i.
        const li = swapped ? W - 1 - v : u, lj = swapped ? u : v;
        out.push(c[grid.get(`${oi + li},${oj + lj}`)!]);
      }
      bestGrid = out;
    }
  }
  if (!bestGrid) return { fail: `lattice of ${grid.size} connected corners has no full ${cols} x ${rows} block` };
  return { grid: bestGrid, spacing: d };
}

/** Gradient-orthogonality refinement of one corner (continuous coords). */
function refineSaddle(gs: Float32Array, w: number, h: number, p0: Pt, R: number): Pt {
  let px = p0.x, py = p0.y;
  const sw = R * 0.5;
  for (let it = 0; it < 20; it++) {
    let a00 = 0, a01 = 0, a11 = 0, b0 = 0, b1 = 0;
    const xa = Math.max(1, Math.floor(px - R)), xb = Math.min(w - 2, Math.ceil(px + R));
    const ya = Math.max(1, Math.floor(py - R)), yb = Math.min(h - 2, Math.ceil(py + R));
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
      const qx = x + 0.5, qy = y + 0.5;
      const d2 = (qx - px) ** 2 + (qy - py) ** 2;
      if (d2 > R * R) continue;
      const wt = Math.exp(-d2 / (2 * sw * sw));
      const gx = (gs[y * w + x + 1] - gs[y * w + x - 1]) / 2, gy = (gs[(y + 1) * w + x] - gs[(y - 1) * w + x]) / 2;
      const a = wt * gx * gx, b = wt * gx * gy, c = wt * gy * gy;
      a00 += a; a01 += b; a11 += c;
      b0 += a * qx + b * qy; b1 += b * qx + c * qy;
    }
    const det = a00 * a11 - a01 * a01;
    if (!(det > 1e-9 * (a00 + a11) * (a00 + a11))) break;
    const nx = (a11 * b0 - a01 * b1) / det, ny = (a00 * b1 - a01 * b0) / det;
    const mv = Math.hypot(nx - px, ny - py);
    if (mv > R * 0.7) break;
    px = nx; py = ny;
    if (mv < 0.002) break;
  }
  return { x: px, y: py };
}

/** Find the cols x rows inner corners of a checkerboard (cols x rows INNER corners, i.e. (cols+1) x (rows+1) squares). */
export function detectCheckerboard(img: PhotoImage, cols: number, rows: number): CheckerResult {
  if (cols < 3 || rows < 3) return { ok: false, reason: 'The board needs at least 3 x 3 inner corners.' };
  const full = toGray(img);
  const f = img.width > 1400 ? Math.ceil(img.width / 1200) : 1;
  const ds = downscale(full, img.width, img.height, f);
  let lastFail = 'no corner candidates';
  for (const sigma of [1.5, 2.5, 4, 6]) {
    const cand = saddleCandidates(ds.data, ds.w, ds.h, sigma);
    const res = assemble(cand, cols, rows);
    if ('fail' in res) { lastFail = res.fail; continue; }
    const sp = res.spacing * f;
    const R = Math.max(4, Math.min(16, Math.round(0.35 * sp)));
    const gs = gaussBlur(full, img.width, img.height, 0.8);
    const corners = res.grid.map((p) => refineSaddle(gs, img.width, img.height, { x: p.x * f, y: p.y * f }, R));
    return { ok: true, corners, spacingPx: sp };
  }
  return { ok: false, reason: `Could not find the ${cols} x ${rows} inner-corner checkerboard (${lastFail}). Fill most of the photo with the board, keep it sharp and square-on, and check the corner counts.` };
}
