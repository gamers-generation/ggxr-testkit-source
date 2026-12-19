// SPDX-License-Identifier: GPL-3.0-only
import type { RGB3 } from './frame';

const h2 = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

/** Exact '#rrggbb' for a canvas fillStyle. */
export const rgbToCss = (c: RGB3): string => '#' + h2(c[0]) + h2(c[1]) + h2(c[2]);
