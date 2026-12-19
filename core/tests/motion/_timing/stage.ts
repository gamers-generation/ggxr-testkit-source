// SPDX-License-Identifier: GPL-3.0-only
// One canvas, sized once to round(w*dpr) x round(h*dpr); only resized on a window resize (never per frame).
import type { TestContext } from '../../../types';

export interface Stage {
  canvas: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  /** Backing-store size in device pixels. */
  w: number;
  h: number;
  dpr: number;
  destroy(): void;
}

export const MONO = 'Consolas, "Courier New", monospace';
export const font = (px: number, bold = true): string => `${bold ? 'bold ' : ''}${Math.max(6, Math.round(px))}px ${MONO}`;

/** Conservative monospace advance (em) used to budget text widths without measureText. */
export const CHAR_W = 0.62;
/** Largest font px <= px for which `chars` characters fit in maxW. */
export function fitPx(chars: number, maxW: number, px: number): number {
  return Math.max(8, Math.min(Math.round(px), Math.floor(maxW / (Math.max(1, chars) * CHAR_W))));
}
export function fitFont(text: string, maxW: number, px: number, bold = true): string {
  return font(fitPx(text.length, maxW, px), bold);
}
/** Greedy word wrap to at most maxChars per line. */
export function wrapLines(text: string, maxChars: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && (line + ' ' + word).length > maxChars) { out.push(line); line = word; }
    else line = line ? line + ' ' + word : word;
  }
  if (line) out.push(line);
  return out;
}

/** Creates the canvas and calls `layout(stage)` on mount and on every window resize. */
export function createStage(el: HTMLElement, ctx: TestContext, layout: (s: Stage) => void): Stage {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100vw;height:100vh;margin:0;padding:0;border:0';
  const g = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' } as CanvasRenderingContext2DSettings);
  if (!g) throw new Error('2D canvas context unavailable');
  el.appendChild(canvas);
  const stage: Stage = {
    canvas, g, w: 1, h: 1, dpr: 1,
    destroy() {
      window.removeEventListener('resize', onResize);
      canvas.remove();
    },
  };
  const size = (): void => {
    stage.dpr = window.devicePixelRatio || ctx.display.dpr || 1;
    stage.w = Math.max(1, Math.round(ctx.display.width * stage.dpr));
    stage.h = Math.max(1, Math.round(ctx.display.height * stage.dpr));
    if (canvas.width !== stage.w) canvas.width = stage.w;
    if (canvas.height !== stage.h) canvas.height = stage.h;
    g.imageSmoothingEnabled = false;
    layout(stage);
  };
  const onResize = (): void => {
    ctx.display.width = window.innerWidth || ctx.display.width;
    ctx.display.height = window.innerHeight || ctx.display.height;
    size();
  };
  window.addEventListener('resize', onResize);
  size();
  return stage;
}
