// SPDX-License-Identifier: GPL-3.0-only
// Shared helpers for the colour tests (pure, no DOM at import time).
import type { TestContext } from '../../types';

export interface RGB { r: number; g: number; b: number }

/** Minimal slice of CanvasRenderingContext2D used for painting (mockable in tests). */
export interface PaintTarget {
  fillStyle: string | CanvasGradient | CanvasPattern;
  imageSmoothingEnabled: boolean;
  fillRect(x: number, y: number, w: number, h: number): void;
}

const h2 = (n: number) => n.toString(16).padStart(2, '0');

export function toHex(c: RGB): string {
  return `#${h2(c.r)}${h2(c.g)}${h2(c.b)}`;
}

/** Parse '#rrggbb' or '#rgb'. Returns null for anything else. */
export function parseHex(v: unknown): RGB | null {
  if (typeof v !== 'string') return null;
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(v.trim());
  if (!m) return null;
  let s = m[1];
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
}

/** Percent (0-100) to 8-bit code: round(p * 255 / 100). */
export function pctCode(p: number): number {
  return Math.round((p * 255) / 100);
}

/** Integer tile edge: boundaries i*total/n rounded, so n cells tile `total` exactly with no gaps. */
export function edge(i: number, n: number, total: number): number {
  return Math.round((i * total) / n);
}

export interface Stage {
  redraw(): void;
  dispose(): void;
}

/**
 * Create a device-pixel canvas (backing store = round(w*dpr) x round(h*dpr), no smoothing,
 * alpha:false, sRGB) and call draw(g, w, h) with backing-store dimensions on each redraw/resize.
 */
export function mountCanvas(
  el: HTMLElement,
  ctx: TestContext,
  draw: (g: CanvasRenderingContext2D, w: number, h: number) => void,
): Stage {
  let dpr = ctx.display.dpr || 1;
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100vw;height:100vh;margin:0;padding:0;border:0';
  const g = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' } as CanvasRenderingContext2DSettings);
  if (!g) throw new Error('2D canvas context unavailable');
  el.appendChild(canvas);
  const redraw = () => {
    const w = Math.max(1, Math.round(ctx.display.width * dpr));
    const h = Math.max(1, Math.round(ctx.display.height * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    g.imageSmoothingEnabled = false;
    draw(g, canvas.width, canvas.height);
  };
  const onResize = () => {
    ctx.display.width = window.innerWidth || ctx.display.width;
    ctx.display.height = window.innerHeight || ctx.display.height;
    dpr = window.devicePixelRatio || dpr;
    redraw();
  };
  window.addEventListener('resize', onResize);
  redraw();
  return {
    redraw,
    dispose() {
      window.removeEventListener('resize', onResize);
      canvas.remove();
    },
  };
}
