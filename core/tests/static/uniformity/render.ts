// SPDX-License-Identifier: GPL-3.0-only
import { Frame, drawTextCentered, gray, labelScale, edge, TEXT_HEIGHT, type RGB3 } from '../_shared/frame';

/** Levels in percent. Exact 8-bit code = Math.round(p / 100 * 255). */
export const LEVELS = [5, 10, 20, 50, 75, 100] as const;
export const levelCode = (p: number): number => Math.round((p / 100) * 255);
// 5% -> 13 (12.75), 10% -> 26 (25.5 rounds up), 20% -> 51, 50% -> 128 (127.5 rounds up),
// 75% -> 191 (191.25), 100% -> 255.

export interface Field {
  /** Value of the `level` param. */
  value: string;
  name: string;
  rgb: RGB3;
}

const percent = (p: number): Field => ({ value: String(p), name: `${p}%`, rgb: gray(levelCode(p)) });
const code = (name: string, value: string, r: number, g: number, b: number): Field => ({ value, name, rgb: [r, g, b] });

/** Fields in stepping order: the percentage levels, the other low greys (Grey 128 is the 50% level), then the tints. */
export const FIELDS: readonly Field[] = [
  ...LEVELS.map(percent),
  code('Grey 16', 'grey16', 16, 16, 16), code('Grey 32', 'grey32', 32, 32, 32), code('Grey 64', 'grey64', 64, 64, 64),
  code('Red 32', 'red32', 32, 0, 0), code('Green 32', 'green32', 0, 32, 0), code('Blue 32', 'blue32', 0, 0, 32),
  code('Red 64', 'red64', 64, 0, 0), code('Green 64', 'green64', 0, 64, 0), code('Blue 64', 'blue64', 0, 0, 64),
];

export interface UniState { level: number; zones: boolean }

/** Overlay colour: white on dark fields, black on light fields. */
export const overlayCode = (code: number): number => (code < 128 ? 255 : 0);

/** Zone line positions (1 px lines): x = floor(i*w/3), y = floor(i*h/3) for i = 1, 2. */
export function zoneLines(w: number, h: number): { xs: number[]; ys: number[] } {
  return { xs: [edge(1, 3, w), edge(2, 3, w)], ys: [edge(1, 3, h), edge(2, 3, h)] };
}

export function render(w: number, h: number, s: UniState): Uint8ClampedArray {
  const { rgb } = FIELDS[s.level];
  const f = new Frame(w, h);
  f.fill(rgb);
  if (s.zones) {
    const o = gray(overlayCode(Math.max(...rgb)));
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
