// SPDX-License-Identifier: GPL-3.0-only
import { clamp, type Rect, type Target } from '../common';

export type Variant = 'white-on-black' | 'black-on-white';
export const VARIANTS: Variant[] = ['white-on-black', 'black-on-white'];

/** Exact colours: foreground box / background. */
export const COLORS: Record<Variant, { box: string; bg: string }> = {
  'white-on-black': { box: '#ffffff', bg: '#000000' },
  'black-on-white': { box: '#000000', bg: '#ffffff' },
};

/** Clamp a box so that 1 <= w <= W, 1 <= h <= H and it lies fully on screen. All device px. */
export function clampBox(b: Rect, W: number, H: number): Rect {
  const w = clamp(Math.round(b.w), 1, W);
  const h = clamp(Math.round(b.h), 1, H);
  return { w, h, x: clamp(Math.round(b.x), 0, W - w), y: clamp(Math.round(b.y), 0, H - h) };
}

/** Box of w x h centred on screen (odd remainders round up: x = round((W-w)/2)). */
export function centredBox(w: number, h: number, W: number, H: number): Rect {
  const bw = clamp(Math.round(w), 1, W), bh = clamp(Math.round(h), 1, H);
  return { w: bw, h: bh, x: Math.round((W - bw) / 2), y: Math.round((H - bh) / 2) };
}

/** Grow/shrink by (dw,dh) px keeping the centre (x -= floor(dw/2)). */
export function resizeBox(b: Rect, dw: number, dh: number, W: number, H: number): Rect {
  const w = clamp(b.w + dw, 1, W), h = clamp(b.h + dh, 1, H);
  return clampBox({ w, h, x: b.x - Math.floor((w - b.w) / 2), y: b.y - Math.floor((h - b.h) / 2) }, W, H);
}

export const moveBox = (b: Rect, dx: number, dy: number, W: number, H: number): Rect =>
  clampBox({ ...b, x: b.x + dx, y: b.y + dy }, W, H);

export function renderStray(g: Target, W: number, H: number, box: Rect, variant: Variant): void {
  const c = COLORS[variant];
  g.imageSmoothingEnabled = false;
  g.fillStyle = c.bg;
  g.fillRect(0, 0, W, H);
  g.fillStyle = c.box;
  g.fillRect(box.x, box.y, box.w, box.h);
}

export const hudText = (b: Rect, variant: Variant, W: number, H: number): string =>
  `${variant}  box ${b.w}x${b.h} px  at x=${b.x} y=${b.y}  (${(100 * b.w * b.h / (W * H)).toFixed(2)}% of ${W}x${H})`;
