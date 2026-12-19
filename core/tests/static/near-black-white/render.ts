// SPDX-License-Identifier: GPL-3.0-only
import { Frame, drawTextCentered, edge, gray, labelScale, TEXT_HEIGHT } from '../_shared/frame';

export type View = 'near-black' | 'near-white' | 'pluge-0' | 'pluge-16';
export const VIEWS: readonly View[] = ['near-black', 'near-white', 'pluge-0', 'pluge-16'];

/** Near-black bars: codes 0..20 (21 bars). Near-white bars: codes 230..255 (26 bars). */
export const BLACK_CODES: readonly number[] = Array.from({ length: 21 }, (_, i) => i);
export const WHITE_CODES: readonly number[] = Array.from({ length: 26 }, (_, i) => 230 + i);

/** PLUGE: background code and bar offsets. Bars = base + offset, only codes >= 0 are drawn. */
export const PLUGE_OFFSETS: readonly number[] = [-4, -2, 0, 2, 4];
export const plugeBars = (base: number): number[] => PLUGE_OFFSETS.map((o) => base + o).filter((c) => c >= 0);
// base 0  -> bars 0, 2, 4          (0 is the reference: must be invisible on the 0 background)
// base 16 -> bars 12, 14, 16, 18, 20 (16 is video black; 12/14 sit below it and 18/20 above it)

export interface NbwState { view: number }

/** Height of the label strip along the bottom, in device pixels. */
export const stripHeight = (h: number): number => Math.round(h * 0.12);

/** Bar i of n spans x in [floor(i*w/n), floor((i+1)*w/n)). Equal widths to within 1 px. */
export const barSpan = (i: number, n: number, w: number): [number, number] => [edge(i, n, w), edge(i + 1, n, w)];

/** PLUGE bar i of n: slots 2n+1 across the width, bar in odd slots. y span 20%..70% of height. */
export function plugeSpan(i: number, n: number, w: number): [number, number] {
  return [edge(2 * i + 1, 2 * n + 1, w), edge(2 * i + 2, 2 * n + 1, w)];
}
export const plugeY = (h: number): [number, number] => [Math.round(h * 0.2), Math.round(h * 0.7)];

export function render(w: number, h: number, s: NbwState): Uint8ClampedArray {
  const f = new Frame(w, h);
  const sc = labelScale(h);
  const view = VIEWS[s.view];
  if (view === 'near-black' || view === 'near-white') {
    const codes = view === 'near-black' ? BLACK_CODES : WHITE_CODES;
    const sh = stripHeight(h);
    const barH = h - sh;
    // label strip: black (0) with grey text on near-black; white (255) with black text on near-white
    const stripBg = view === 'near-black' ? 0 : 255;
    const textC = view === 'near-black' ? 128 : 0;
    f.rect(0, barH, w, sh, gray(stripBg));
    codes.forEach((c, i) => {
      const [x0, x1] = barSpan(i, codes.length, w);
      f.rect(x0, 0, x1 - x0, barH, gray(c));
      drawTextCentered(f, Math.floor((x0 + x1) / 2), barH + Math.floor((sh - TEXT_HEIGHT * sc) / 2), String(c), sc, gray(textC));
    });
  } else {
    const base = view === 'pluge-0' ? 0 : 16;
    f.fill(gray(base));
    const bars = plugeBars(base);
    const [y0, y1] = plugeY(h);
    bars.forEach((c, i) => {
      const [x0, x1] = plugeSpan(i, bars.length, w);
      f.rect(x0, y0, x1 - x0, y1 - y0, gray(c));
      drawTextCentered(f, Math.floor((x0 + x1) / 2), y1 + 2 * sc, String(c), sc, gray(64));
    });
    drawTextCentered(f, Math.floor(w / 2), Math.round(h * 0.1), `PLUGE BG ${base}`, sc, gray(64));
  }
  return f.data;
}

export function describeView(s: NbwState): string {
  const v = VIEWS[s.view];
  if (v === 'near-black') return 'Near-black steps: codes 0-20 (21 bars, left to right)';
  if (v === 'near-white') return 'White clipping steps: codes 230-255 (26 bars, left to right)';
  const base = v === 'pluge-0' ? 0 : 16;
  return `PLUGE on ${base}: bars ${plugeBars(base).join(', ')}`;
}
