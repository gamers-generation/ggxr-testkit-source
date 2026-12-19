// SPDX-License-Identifier: GPL-3.0-only
import { clamp, type Rect, type Target } from '../common';

export type Edge = 'left' | 'right' | 'top' | 'bottom';
export const EDGES: Edge[] = ['left', 'right', 'top', 'bottom'];

/** Outer edges in device px: the frame covers x in [left,right), y in [top,bottom). */
export interface Frame { left: number; right: number; top: number; bottom: number }

export const MIN_FRAME = 8;     // smallest frame dimension (px)
export const LINE = 2;          // frame line thickness (px), drawn inside the outer edges
export const HANDLE_LONG = 80;  // handle size along the edge
export const HANDLE_THICK = 24; // handle size across the edge

export const COLORS = { bg: '#000000', line: '#ffffff', handle: '#ffff00', active: '#00ff00' };

export const fullFrame = (W: number, H: number): Frame => ({ left: 0, right: W, top: 0, bottom: H });
export const frameW = (f: Frame): number => f.right - f.left;
export const frameH = (f: Frame): number => f.bottom - f.top;

/** Set one edge to an absolute device-px position, keeping MIN_FRAME and the screen bounds. */
export function setEdge(f: Frame, e: Edge, v: number, W: number, H: number): Frame {
  const n = Math.round(v);
  switch (e) {
    case 'left': return { ...f, left: clamp(n, 0, f.right - MIN_FRAME) };
    case 'right': return { ...f, right: clamp(n, f.left + MIN_FRAME, W) };
    case 'top': return { ...f, top: clamp(n, 0, f.bottom - MIN_FRAME) };
    case 'bottom': return { ...f, bottom: clamp(n, f.top + MIN_FRAME, H) };
  }
}

export function nudge(f: Frame, e: Edge, delta: number, W: number, H: number): Frame {
  return setEdge(f, e, f[e] + delta, W, H);
}

export const isVertical = (e: Edge): boolean => e === 'left' || e === 'right'; // vertical LINE (moves in x)

/** Handle rectangles (inside the frame, centred along each edge). */
export function handleRect(f: Frame, e: Edge): Rect {
  const mx = Math.round((f.left + f.right) / 2), my = Math.round((f.top + f.bottom) / 2);
  const long = HANDLE_LONG, th = HANDLE_THICK;
  switch (e) {
    case 'left': return { x: f.left, y: my - long / 2, w: th, h: long };
    case 'right': return { x: f.right - th, y: my - long / 2, w: th, h: long };
    case 'top': return { x: mx - long / 2, y: f.top, w: long, h: th };
    case 'bottom': return { x: mx - long / 2, y: f.bottom - th, w: long, h: th };
  }
}

/** Nearest edge whose line is within tol px of (x,y) (and (x,y) lies within the frame extent +- tol). */
export function hitEdge(f: Frame, x: number, y: number, tol: number): Edge | null {
  let best: Edge | null = null, bd = Infinity;
  for (const e of EDGES) {
    let d: number, inRange: boolean;
    if (isVertical(e)) { d = Math.abs(x - f[e]); inRange = y >= f.top - tol && y <= f.bottom + tol; }
    else { d = Math.abs(y - f[e]); inRange = x >= f.left - tol && x <= f.right + tol; }
    if (inRange && d <= tol && d < bd) { bd = d; best = e; }
  }
  return best;
}

export function renderFrame(g: Target, W: number, H: number, f: Frame, active: Edge): void {
  g.imageSmoothingEnabled = false;
  g.fillStyle = COLORS.bg;
  g.fillRect(0, 0, W, H);
  g.fillStyle = COLORS.line;
  const w = frameW(f), h = frameH(f);
  g.fillRect(f.left, f.top, w, LINE);
  g.fillRect(f.left, f.bottom - LINE, w, LINE);
  g.fillRect(f.left, f.top, LINE, h);
  g.fillRect(f.right - LINE, f.top, LINE, h);
  for (const e of EDGES) {
    const r = handleRect(f, e);
    g.fillStyle = e === active ? COLORS.active : COLORS.handle;
    g.fillRect(r.x, r.y, r.w, r.h);
  }
}
