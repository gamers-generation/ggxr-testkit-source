// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture } from '../../../types';

/** +1 next (ArrowRight), -1 previous (ArrowLeft), 0 otherwise. */
export function keyStep(key: string): 1 | -1 | 0 {
  if (key === 'ArrowRight') return 1;
  if (key === 'ArrowLeft') return -1;
  return 0;
}

/** swipe-left = next (+1), swipe-right = previous (-1). tap is handled by each test. */
export function swipeStep(g: Gesture): 1 | -1 | 0 {
  if (g === 'swipe-left') return 1;
  if (g === 'swipe-right') return -1;
  return 0;
}

export const wrap = (i: number, n: number): number => ((i % n) + n) % n;

/** Pick the next / previous entry of a list relative to a value (wraps; unknown value starts at the edge). */
export function stepInList(list: readonly number[], cur: number, d: 1 | -1): number {
  const i = list.indexOf(cur);
  if (i < 0) return d > 0 ? list[0] : list[list.length - 1];
  return list[wrap(i + d, list.length)];
}
