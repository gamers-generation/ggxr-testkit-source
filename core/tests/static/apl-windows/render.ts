// SPDX-License-Identifier: GPL-3.0-only
import { Frame, drawText, gray, labelScale, TEXT_HEIGHT } from '../_shared/frame';

/** Window sizes as percent of screen AREA. */
export const SIZES_PCT = [1, 2, 5, 10, 25, 50, 100] as const;

export const WINDOW_CODE = 255;
export const BLACK_SURROUND = 0;
export const GREY_SURROUND = 64;

export interface AplState { size: number; grey: boolean; label: boolean }

export interface WindowRect { x: number; y: number; w: number; h: number }

/**
 * Centred window with the display's aspect ratio covering `pct` percent of the screen area.
 * ww = round(W * sqrt(a)); wh = round(a * W * H / ww). The pixel count ww*wh is within half a
 * row/column (ww/2 pixels) of the exact area a*W*H, i.e. within +-1 row/col. 100% is exactly W x H.
 * Position: x = floor((W-ww)/2), y = floor((H-wh)/2).
 */
export function windowRect(W: number, H: number, pct: number): WindowRect {
  const a = pct / 100;
  const ww = Math.min(W, Math.max(1, Math.round(W * Math.sqrt(a))));
  const wh = Math.min(H, Math.max(1, Math.round((a * W * H) / ww)));
  return { x: Math.floor((W - ww) / 2), y: Math.floor((H - wh) / 2), w: ww, h: wh };
}

export function render(W: number, H: number, s: AplState): Uint8ClampedArray {
  const pct = SIZES_PCT[s.size];
  const f = new Frame(W, H);
  f.fill(gray(s.grey ? GREY_SURROUND : BLACK_SURROUND));
  const r = windowRect(W, H, pct);
  f.rect(r.x, r.y, r.w, r.h, gray(WINDOW_CODE));
  if (s.label) {
    const sc = labelScale(H);
    const m = 4 * sc;
    const ty = H - m - TEXT_HEIGHT * sc;
    const inside = m >= r.x && m < r.x + r.w && ty >= r.y && ty < r.y + r.h;
    drawText(f, m, ty, `${pct}%`, sc, gray(inside ? 0 : 160));
  }
  return f.data;
}
