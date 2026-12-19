// SPDX-License-Identifier: GPL-3.0-only
import { lineRects, rect, text, SANS, type Op } from '../_shared/ops';

export const WHITE = '#ffffff';
export const BLACK = '#000000';
export const VIEW_NAMES = ['White on black', 'Black on white (inverse)'] as const;
export const RADIAL_COUNT = 24;
export const CROSS_LATTICE = { nx: 5, ny: 3 } as const;
export const DOT_LATTICE = { nx: 12, ny: 7 } as const;
const EXPONENT = 1.8;

/**
 * Offsets (px, > 0) of grid lines from the centre line, towards one edge. Spacing at the centre is about
 * `spacing` px and shrinks smoothly toward the edge (dense at the edges, where lateral colour shows most).
 * Minimum gap is 3 px so adjacent lines never merge.
 */
export function gridOffsets(half: number, spacing: number): number[] {
  const n = Math.max(4, Math.round((half * EXPONENT) / Math.max(4, spacing)));
  const out: number[] = [];
  let last = 0;
  for (let i = 1; i <= n; i++) {
    const p = Math.round(half * (1 - Math.pow(1 - i / n, EXPONENT)));
    if (p > half) break;
    if (p - last >= 3) { out.push(p); last = p; }
  }
  return out;
}

export function lattice(w: number, h: number, nx: number, ny: number): [number, number][] {
  const out: [number, number][] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out.push([Math.round((w * (i + 0.5)) / nx), Math.round((h * (j + 0.5)) / ny)]);
  return out;
}

export function layoutCA(w: number, h: number, view: number, spacing: number): { ops: Op[]; hud: string } {
  const inv = view === 1;
  const fg = inv ? BLACK : WHITE, bg = inv ? WHITE : BLACK;
  const cx = Math.floor(w / 2), cy = Math.floor(h / 2);
  const ops: Op[] = [rect(0, 0, w, h, bg)];

  // dense grid
  const xs = new Set<number>([cx]), ys = new Set<number>([cy]);
  for (const o of gridOffsets(w - 1 - cx, spacing)) { xs.add(cx + o); if (cx - o >= 0) xs.add(cx - o); }
  for (const o of gridOffsets(h - 1 - cy, spacing)) { ys.add(cy + o); if (cy - o >= 0) ys.add(cy - o); }
  for (const x of xs) ops.push(rect(x, 0, 1, h, fg));
  for (const y of ys) ops.push(rect(0, y, w, 1, fg));

  // radial lines from the centre
  const R = Math.max(w, h);
  for (let k = 0; k < RADIAL_COUNT; k++) {
    const a = (k * 2 * Math.PI) / RADIAL_COUNT;
    ops.push(...lineRects(cx, cy, cx + Math.round(R * Math.cos(a)), cy + Math.round(R * Math.sin(a)), fg, { w, h }));
  }

  // small dots (3x3) and crosshairs (21 px, 1 px) on cleared plates
  for (const [x, y] of lattice(w, h, DOT_LATTICE.nx, DOT_LATTICE.ny)) {
    ops.push(rect(x - 5, y - 5, 11, 11, bg), rect(x - 1, y - 1, 3, 3, fg));
  }
  for (const [x, y] of lattice(w, h, CROSS_LATTICE.nx, CROSS_LATTICE.ny)) {
    ops.push(rect(x - 12, y - 12, 25, 25, bg), rect(x - 10, y, 21, 1, fg), rect(x, y - 10, 1, 21, fg));
  }
  ops.push(rect(cx - 90, cy + 30, 180, 22, bg));
  ops.push(text('Chromatic aberration', cx, cy + 46, 14, fg, SANS, 'center'));

  return { ops, hud: `${VIEW_NAMES[view]}  grid ~${spacing} px centre, denser toward edges  [←/→/Space or swipe: invert]` };
}
