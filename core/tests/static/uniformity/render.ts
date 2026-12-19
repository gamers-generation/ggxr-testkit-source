// SPDX-License-Identifier: GPL-3.0-only
import { Frame, drawTextCentered, gray, labelScale, edge, TEXT_HEIGHT } from '../_shared/frame';

/** Levels in percent. Exact 8-bit code = Math.round(p / 100 * 255). */
export const LEVELS = [5, 10, 20, 50, 75, 100] as const;
export const levelCode = (p: number): number => Math.round((p / 100) * 255);
// 5% -> 13 (12.75), 10% -> 26 (25.5 rounds up), 20% -> 51, 50% -> 128 (127.5 rounds up),
// 75% -> 191 (191.25), 100% -> 255.

export interface UniState { level: number; zones: boolean }

/** Overlay colour: white on dark fields, black on light fields. */
export const overlayCode = (code: number): number => (code < 128 ? 255 : 0);

/** Zone line positions (1 px lines): x = floor(i*w/3), y = floor(i*h/3) for i = 1, 2. */
export function zoneLines(w: number, h: number): { xs: number[]; ys: number[] } {
  return { xs: [edge(1, 3, w), edge(2, 3, w)], ys: [edge(1, 3, h), edge(2, 3, h)] };
}

export function render(w: number, h: number, s: UniState): Uint8ClampedArray {
  const code = levelCode(LEVELS[s.level]);
  const f = new Frame(w, h);
  f.fill(gray(code));
  if (s.zones) {
    const o = gray(overlayCode(code));
    const { xs, ys } = zoneLines(w, h);
    for (const x of xs) f.rect(x, 0, 1, h, o);
    for (const y of ys) f.rect(0, y, w, 1, o);
    const sc = labelScale(h);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const cx = Math.floor((edge(c, 3, w) + edge(c + 1, 3, w)) / 2);
        const cy = Math.floor((edge(r, 3, h) + edge(r + 1, 3, h)) / 2) - Math.floor((TEXT_HEIGHT * sc) / 2);
        drawTextCentered(f, cx, cy, String(r * 3 + c + 1), sc, o);
      }
    }
  }
  return f.data;
}
