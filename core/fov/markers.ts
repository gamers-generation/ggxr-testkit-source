// SPDX-License-Identifier: GPL-3.0-only
// GGXR fiducial marker family (original design, not ArUco and not from any library).
//
// A marker is a 7 x 7 grid of square cells. The outer ring (24 cells) is solid white. The inner 5 x 5 cells carry a
// 25-bit code (white = 1, black = 0, bit index = row * 5 + col, row 0 at the top). Five codes exist: one per screen
// corner (TL, TR, BL, BR) and one for the centre. The codes were picked so that:
//  - every code has 9..16 white cells (the inner area always has both levels, so the decoder can self-calibrate),
//  - the 4 rotations of one code differ from each other in >= 8 bits (rotation-asymmetric: the corner is unambiguous),
//  - any two of the 20 rotated words (5 codes x 4 rotations) differ in >= 8 bits (up to 2 bit errors are corrected).
// The marker is drawn white on black with its outer corner on the screen corner.

export const MARKER_CELLS = 7;

export type MarkerName = 'TL' | 'TR' | 'BL' | 'BR' | 'C';
export const MARKER_NAMES: MarkerName[] = ['TL', 'TR', 'BL', 'BR', 'C'];

export const MARKER_CODES: readonly number[] = [0xa7238, 0x878f5, 0x1d1ef63, 0x118c12e, 0x1912069];

export const popcount = (x: number): number => { let n = 0; x >>>= 0; while (x) { n += x & 1; x >>>= 1; } return n; };

/** Rotate a 5x5 code 90 degrees clockwise (new[r][c] = old[4-c][r]). */
export function rotateCode(w: number): number {
  let o = 0;
  for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) {
    if ((w >> ((4 - c) * 5 + r)) & 1) o |= 1 << (r * 5 + c);
  }
  return o >>> 0;
}

/** 49 cells (row-major 7x7), 1 = white. */
export function markerCells(id: number): number[] {
  const code = MARKER_CODES[id];
  const cells: number[] = [];
  for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) {
    if (r === 0 || r === 6 || c === 0 || c === 6) cells.push(1);
    else cells.push((code >> ((r - 1) * 5 + (c - 1))) & 1);
  }
  return cells;
}

export interface CodeMatch { id: number; rotation: number; distance: number }

/** Best dictionary match of an observed 25-bit word over the 4 rotations. `rotation` k: observed = rotateCW^k(code). */
export function matchCode(word: number, maxDistance = 2): CodeMatch | null {
  let best: CodeMatch | null = null;
  for (let id = 0; id < MARKER_CODES.length; id++) {
    let c = MARKER_CODES[id];
    for (let k = 0; k < 4; k++) {
      const d = popcount((word ^ c) >>> 0);
      if (!best || d < best.distance) best = { id, rotation: k, distance: d };
      c = rotateCode(c);
    }
  }
  return best && best.distance <= maxDistance ? best : null;
}
