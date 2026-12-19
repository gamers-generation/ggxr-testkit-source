// SPDX-License-Identifier: GPL-3.0-only
import { SANS, rect, text, type Op } from '../_shared/ops';

export const W = '#ffffff', K = '#000000', RED = '#ff0000', GRN = '#00ff00', BLU = '#0000ff', MAG = '#ff00ff';
export const VIEW_NAMES = [
  '1 px checkerboard (white/black)',
  'Line pairs: 1 px H | 1 px V | 2 px H | 2 px V',
  'Chroma test: red/blue columns | rows | checker | colour text',
  'Chroma test: full-screen red/blue 1 px columns',
  'Chroma test: full-screen green/magenta 1 px columns',
] as const;

const tile = (x: number, y: number, w: number, h: number, tw: number, th: number, px: string[]): Op =>
  ({ k: 'tile', x, y, w, h, tw, th, px });

/** Colour-on-colour text rows: [text colour, background colour]. */
export const TEXT_PAIRS: [string, string][] = [
  [RED, BLU], [BLU, RED], [GRN, MAG], ['#ffff00', BLU], [W, RED], ['#00ffff', RED], [K, GRN],
];

export function quadrants(w: number, h: number): [number, number, number, number][] {
  const hw = Math.floor(w / 2), hh = Math.floor(h / 2);
  return [[0, 0, hw, hh], [hw, 0, w - hw, hh], [0, hh, hw, h - hh], [hw, hh, w - hw, h - hh]];
}

export function layoutLinePairs(w: number, h: number, view: number): { ops: Op[]; hud: string } {
  const ops: Op[] = [];
  const hud = `${view + 1}/${VIEW_NAMES.length}  ${VIEW_NAMES[view]}  [←/→/Space or swipe]`;
  const [q0, q1, q2, q3] = quadrants(w, h);
  if (view === 0) ops.push(tile(0, 0, w, h, 2, 2, [W, K, K, W]));
  else if (view === 1) {
    ops.push(tile(q0[0], q0[1], q0[2], q0[3], 1, 2, [W, K]));
    ops.push(tile(q1[0], q1[1], q1[2], q1[3], 2, 1, [W, K]));
    ops.push(tile(q2[0], q2[1], q2[2], q2[3], 1, 4, [W, W, K, K]));
    ops.push(tile(q3[0], q3[1], q3[2], q3[3], 4, 1, [W, W, K, K]));
  } else if (view === 2) {
    ops.push(tile(q0[0], q0[1], q0[2], q0[3], 2, 1, [RED, BLU]));
    ops.push(tile(q1[0], q1[1], q1[2], q1[3], 1, 2, [RED, BLU]));
    ops.push(tile(q2[0], q2[1], q2[2], q2[3], 2, 2, [RED, BLU, BLU, RED]));
    ops.push(rect(q3[0], q3[1], q3[2], q3[3], K));
    const rowH = Math.max(24, Math.min(64, Math.floor(q3[3] / TEXT_PAIRS.length)));
    TEXT_PAIRS.forEach(([fg, bg], i) => {
      const y = q3[1] + i * rowH;
      ops.push(rect(q3[0], y, q3[2], rowH, bg));
      ops.push(text('Chroma 4:4:4 0123 Rgb', q3[0] + 12, y + Math.floor(rowH / 2) + 4, 11, fg, SANS));
      ops.push(text('Sharp edges 16px', q3[0] + 190, y + Math.floor(rowH / 2) + 5, 16, fg, SANS));
      ops.push(text('Text 24', q3[0] + 380, y + Math.floor(rowH / 2) + 8, 24, fg, SANS));
    });
  } else if (view === 3) ops.push(tile(0, 0, w, h, 2, 1, [RED, BLU]));
  else ops.push(tile(0, 0, w, h, 2, 1, [GRN, MAG]));
  return { ops, hud };
}
