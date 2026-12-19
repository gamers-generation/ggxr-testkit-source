// SPDX-License-Identifier: GPL-3.0-only
import { Frame, drawText, edge, gray, labelScale, TEXT_HEIGHT } from '../_shared/frame';

export const GAMMAS = [1.8, 2.0, 2.2, 2.4, 2.6] as const;

/**
 * Solid code whose luminance equals a 50% black/white mix on a display with the given power-law gamma:
 * code = round(255 * 0.5^(1/gamma)).  1.8 -> 174, 2.0 -> 180, 2.2 -> 186, 2.4 -> 191, 2.6 -> 195.
 */
export const gammaCode = (gamma: number): number => Math.round(255 * Math.pow(0.5, 1 / gamma));

/** View 0 = all five rows; views 1..5 = a single full-height row for GAMMAS[view-1]. */
export interface GammaState { view: number }
export const VIEW_COUNT = GAMMAS.length + 1;

export interface Row { gamma: number; y0: number; y1: number }

export function rows(h: number, view: number): Row[] {
  if (view === 0) return GAMMAS.map((g, i) => ({ gamma: g, y0: edge(i, 5, h), y1: edge(i + 1, 5, h) }));
  return [{ gamma: GAMMAS[view - 1], y0: 0, y1: h }];
}

/** Label column width; the 5 patch columns split the remaining width with floor(i*(w-lw)/5). */
export const labelWidth = (w: number): number => Math.round(w * 0.16);

/** Columns: solid, 1 px lines, solid, 1 px checkerboard, solid. */
export function columns(w: number): [number, number][] {
  const lw = labelWidth(w);
  return Array.from({ length: 5 }, (_, c) => [lw + edge(c, 5, w - lw), lw + edge(c + 1, 5, w - lw)] as [number, number]);
}

/** 1 px alternating lines: white (255) on even device rows, black (0) on odd rows. */
export const lineValue = (_x: number, y: number): number => ((y & 1) === 0 ? 255 : 0);
/** 1 px checkerboard: white when (x+y) even. */
export const checkerValue = (x: number, y: number): number => (((x + y) & 1) === 0 ? 255 : 0);

export function render(w: number, h: number, s: GammaState): Uint8ClampedArray {
  const f = new Frame(w, h);
  const sc = labelScale(h);
  const cols = columns(w);
  for (const r of rows(h, s.view)) {
    const code = gammaCode(r.gamma);
    for (let c = 0; c < 5; c++) {
      const [x0, x1] = cols[c];
      if (c === 1 || c === 3) {
        const fn = c === 1 ? lineValue : checkerValue;
        for (let y = r.y0; y < r.y1; y++) for (let x = x0; x < x1; x++) f.px(x, y, gray(fn(x, y)));
      } else {
        f.rect(x0, r.y0, x1 - x0, r.y1 - r.y0, gray(code));
      }
    }
    const ty = Math.floor((r.y0 + r.y1) / 2) - TEXT_HEIGHT * sc - sc;
    const m = 2 * sc;
    drawText(f, m, ty, `G ${r.gamma.toFixed(1)}`, sc, gray(160));
    drawText(f, m, ty + TEXT_HEIGHT * sc + 2 * sc, `CODE ${code}`, sc, gray(160));
  }
  return f.data;
}

export function describeView(s: GammaState): string {
  if (s.view === 0) return `All gammas: ${GAMMAS.map((g) => `${g.toFixed(1)}=${gammaCode(g)}`).join('  ')}  (view at 1:1)`;
  const g = GAMMAS[s.view - 1];
  return `Gamma ${g.toFixed(1)}: solid code ${gammaCode(g)} should match the 1 px patterns  (view at 1:1)`;
}
