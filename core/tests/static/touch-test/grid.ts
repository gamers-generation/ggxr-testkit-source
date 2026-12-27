// SPDX-License-Identifier: GPL-3.0-only
// Dead-spot grid: which cells a finger has passed. Pure; coordinates are in the surface's own units (CSS px).
export interface Grid {
  readonly w: number; readonly h: number;
  readonly cols: number; readonly rows: number;
  readonly reached: Uint8Array;
  count: number;
}

/** Cells of about `cell` units that tile the whole surface, edge to edge. */
export function makeGrid(w: number, h: number, cell: number): Grid {
  const cols = Math.max(1, Math.round(w / cell)), rows = Math.max(1, Math.round(h / cell));
  return { w, h, cols, rows, reached: new Uint8Array(cols * rows), count: 0 };
}

const clamp = (v: number, max: number): number => Math.min(max, Math.max(0, v));

/**
 * Mark every cell the straight line between two readings crosses (a point when they are equal). Readings on or past the
 * far edge belong to the last cell. Returns the indexes reached for the first time.
 */
export function markSegment(g: Grid, x0: number, y0: number, x1: number, y1: number): number[] {
  const u0 = clamp((x0 * g.cols) / g.w, g.cols - 1e-9), v0 = clamp((y0 * g.rows) / g.h, g.rows - 1e-9);
  const u1 = clamp((x1 * g.cols) / g.w, g.cols - 1e-9), v1 = clamp((y1 * g.rows) / g.h, g.rows - 1e-9);
  let cx = Math.floor(u0), cy = Math.floor(v0);
  const ex = Math.floor(u1), ey = Math.floor(v1);
  const dx = u1 - u0, dy = v1 - v0;
  const sx = dx < 0 ? -1 : 1, sy = dy < 0 ? -1 : 1;
  const tdx = dx === 0 ? Infinity : Math.abs(1 / dx), tdy = dy === 0 ? Infinity : Math.abs(1 / dy);
  let tx = dx === 0 ? Infinity : (dx > 0 ? cx + 1 - u0 : u0 - cx) * tdx;
  let ty = dy === 0 ? Infinity : (dy > 0 ? cy + 1 - v0 : v0 - cy) * tdy;
  const fresh: number[] = [];
  const mark = (): void => {
    const i = cy * g.cols + cx;
    if (!g.reached[i]) { g.reached[i] = 1; g.count++; fresh.push(i); }
  };
  mark();
  for (let n = Math.abs(ex - cx) + Math.abs(ey - cy); n > 0; n--) {
    if (cy === ey || (cx !== ex && tx <= ty)) { cx += sx; tx += tdx; } else { cy += sy; ty += tdy; }
    mark();
  }
  return fresh;
}

export const cellsLeft = (g: Grid): number => g.reached.length - g.count;
/** Whole percent, rounded down: 100 only when nothing is left. */
export const coveragePct = (g: Grid): number => Math.floor((g.count * 100) / g.reached.length);
