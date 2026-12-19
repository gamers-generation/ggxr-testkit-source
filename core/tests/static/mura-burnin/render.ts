// SPDX-License-Identifier: GPL-3.0-only
import { Frame, type RGB3 } from '../_shared/frame';

export interface MuraView { name: string; rgb: RGB3 }

/** Fixed order. Exact sRGB 8-bit codes. */
export const VIEWS: readonly MuraView[] = [
  { name: 'Grey 16', rgb: [16, 16, 16] },
  { name: 'Grey 32', rgb: [32, 32, 32] },
  { name: 'Grey 64', rgb: [64, 64, 64] },
  { name: 'Grey 128', rgb: [128, 128, 128] },
  { name: 'Red 32', rgb: [32, 0, 0] },
  { name: 'Green 32', rgb: [0, 32, 0] },
  { name: 'Blue 32', rgb: [0, 0, 32] },
  { name: 'Red 64', rgb: [64, 0, 0] },
  { name: 'Green 64', rgb: [0, 64, 0] },
  { name: 'Blue 64', rgb: [0, 0, 64] },
];

export interface MuraState { view: number }

export function render(w: number, h: number, s: MuraState): Uint8ClampedArray {
  const f = new Frame(w, h);
  f.fill(VIEWS[s.view].rgb);
  return f.data;
}
