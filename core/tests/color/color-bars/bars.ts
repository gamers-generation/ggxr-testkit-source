// SPDX-License-Identifier: GPL-3.0-only
// Colour bars layout and data (pure). All codes are exact sRGB 8-bit.
import { edge, toHex, type PaintTarget, type RGB } from '../shared';

export type Variant = 'bars75' | 'bars100';

export interface Cell { x: number; y: number; w: number; h: number; rgb: RGB; name: string; row: 'bars' | 'skin' | 'near' }

const C = (r: number, g: number, b: number): RGB => ({ r, g, b });

/** 100% bars, left to right: White, Yellow, Cyan, Green, Magenta, Red, Blue, Black (255 on lit channels). */
export const BARS_100: { name: string; rgb: RGB }[] = [
  { name: 'White', rgb: C(255, 255, 255) },
  { name: 'Yellow', rgb: C(255, 255, 0) },
  { name: 'Cyan', rgb: C(0, 255, 255) },
  { name: 'Green', rgb: C(0, 255, 0) },
  { name: 'Magenta', rgb: C(255, 0, 255) },
  { name: 'Red', rgb: C(255, 0, 0) },
  { name: 'Blue', rgb: C(0, 0, 255) },
  { name: 'Black', rgb: C(0, 0, 0) },
];

/** 75% bars: all colour bars at 191 (= round(0.75*255)) on lit channels, including the white bar; black stays 0. */
export const BARS_75: { name: string; rgb: RGB }[] = [
  { name: 'White 75%', rgb: C(191, 191, 191) },
  { name: 'Yellow 75%', rgb: C(191, 191, 0) },
  { name: 'Cyan 75%', rgb: C(0, 191, 191) },
  { name: 'Green 75%', rgb: C(0, 191, 0) },
  { name: 'Magenta 75%', rgb: C(191, 0, 191) },
  { name: 'Red 75%', rgb: C(191, 0, 0) },
  { name: 'Blue 75%', rgb: C(0, 0, 191) },
  { name: 'Black', rgb: C(0, 0, 0) },
];

/**
 * Skin-tone row: eight sRGB codes spanning light to deep skin. APPROXIMATIONS for eyeballing
 * skin rendering, chosen as plausible sRGB values; not a measured or standards-defined set.
 */
export const SKIN_TONES: { name: string; rgb: RGB }[] = [
  { name: 'Skin 1 (very fair)', rgb: C(255, 224, 196) },
  { name: 'Skin 2 (fair)', rgb: C(241, 194, 160) },
  { name: 'Skin 3 (light-medium)', rgb: C(224, 172, 135) },
  { name: 'Skin 4 (medium)', rgb: C(198, 134, 98) },
  { name: 'Skin 5 (tan)', rgb: C(168, 112, 78) },
  { name: 'Skin 6 (brown)', rgb: C(141, 85, 54) },
  { name: 'Skin 7 (dark brown)', rgb: C(98, 60, 42) },
  { name: 'Skin 8 (deep)', rgb: C(60, 38, 30) },
];

/** Near-black (left 8) and near-white (right 8) grey codes, R=G=B. */
export const NEAR_BLACK = [0, 1, 2, 3, 4, 6, 8, 12];
export const NEAR_WHITE = [235, 240, 245, 248, 250, 252, 254, 255];

export interface Layout { variant: Variant; skin: boolean; near: boolean }

/**
 * Tile the screen: bars (60% of height, or 70% / 100% when fewer rows), then the skin row and the
 * near-black/white row (20% each when both shown, else 30%). All edges are integer device pixels
 * from edge(i,n,total) so cells tile exactly.
 */
export function layoutBars(W: number, H: number, l: Layout): Cell[] {
  const rows: { row: Cell['row']; share: number }[] = [{ row: 'bars', share: 0 }];
  if (l.skin) rows.push({ row: 'skin', share: 0 });
  if (l.near) rows.push({ row: 'near', share: 0 });
  const shares = rows.length === 3 ? [6, 2, 2] : rows.length === 2 ? [7, 3] : [1];
  const tot = shares.reduce((a, b) => a + b, 0);
  const out: Cell[] = [];
  let acc = 0;
  rows.forEach((r, ri) => {
    const y0 = edge(acc, tot, H);
    acc += shares[ri];
    const y1 = edge(acc, tot, H);
    let items: { name: string; rgb: RGB }[];
    if (r.row === 'bars') items = l.variant === 'bars75' ? BARS_75 : BARS_100;
    else if (r.row === 'skin') items = SKIN_TONES;
    else {
      items = [...NEAR_BLACK, ...NEAR_WHITE].map((v) => ({ name: `Grey ${v}`, rgb: C(v, v, v) }));
    }
    const n = items.length;
    items.forEach((it, i) => {
      const x0 = edge(i, n, W);
      const x1 = edge(i + 1, n, W);
      out.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, rgb: it.rgb, name: it.name, row: r.row });
    });
  });
  return out;
}

export function paintBars(g: PaintTarget, W: number, H: number, l: Layout): void {
  g.imageSmoothingEnabled = false;
  g.fillStyle = '#000000';
  g.fillRect(0, 0, W, H);
  for (const c of layoutBars(W, H, l)) {
    g.fillStyle = toHex(c.rgb);
    g.fillRect(c.x, c.y, c.w, c.h);
  }
}

export function hudText(l: Layout): string {
  const v = l.variant === 'bars75' ? '75% bars (colours at 191)' : '100% bars (colours at 255)';
  return `${v}  skin row ${l.skin ? 'on' : 'off'}  near-black/white row ${l.near ? 'on' : 'off'}`;
}
