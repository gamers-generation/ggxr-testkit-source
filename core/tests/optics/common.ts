// SPDX-License-Identifier: GPL-3.0-only
// Shared helpers for the optics tests: a mockable paint target, integer-exact
// ellipse/ring spans, a software framebuffer (used by unit tests) and a small
// canvas host that sizes the backing store to device pixels.
import type { TestContext } from '../../types';

export interface Rect { x: number; y: number; w: number; h: number }

/** Slice of CanvasRenderingContext2D used for painting (a real 2D context satisfies it). */
export interface Target {
  fillStyle: string | CanvasGradient | CanvasPattern;
  imageSmoothingEnabled: boolean;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
}

export const hex2 = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
/** Neutral grey #nnnnnn from an 8-bit code. */
export const grey = (n: number): string => `#${hex2(n)}${hex2(n)}${hex2(n)}`;
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function ptInRect(x: number, y: number, r: Rect, pad = 0): boolean {
  return x >= r.x - pad && x < r.x + r.w + pad && y >= r.y - pad && y < r.y + r.h + pad;
}

/** Inclusive pixel spans [y, x0, x1] of the ellipse centred (cx,cy) radii (rx,ry): pixel (x,y)
 *  is inside when its centre (x+.5, y+.5) satisfies ((x+.5-cx)/rx)^2 + ((y+.5-cy)/ry)^2 <= 1. */
export function ellipseSpans(cx: number, cy: number, rx: number, ry: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  if (rx <= 0 || ry <= 0) return out;
  const y0 = Math.ceil(cy - ry - 0.5);
  const y1 = Math.floor(cy + ry - 0.5);
  for (let y = y0; y <= y1; y++) {
    const dy = (y + 0.5 - cy) / ry;
    const t = 1 - dy * dy;
    if (t < 0) continue;
    const hw = rx * Math.sqrt(t);
    const xl = Math.ceil(cx - hw - 0.5);
    const xr = Math.floor(cx + hw - 0.5);
    if (xr >= xl) out.push([y, xl, xr]);
  }
  return out;
}

export function fillEllipse(g: Target, cx: number, cy: number, rx: number, ry: number): void {
  for (const [y, x0, x1] of ellipseSpans(cx, cy, rx, ry)) g.fillRect(x0, y, x1 - x0 + 1, 1);
}

/** Ellipse outline of thickness t (device px), drawn inward from the outer radii. */
export function strokeEllipse(g: Target, cx: number, cy: number, rx: number, ry: number, t: number): void {
  const inner = new Map<number, [number, number]>();
  for (const [y, a, b] of ellipseSpans(cx, cy, rx - t, ry - t)) inner.set(y, [a, b]);
  for (const [y, x0, x1] of ellipseSpans(cx, cy, rx, ry)) {
    const i = inner.get(y);
    if (!i) g.fillRect(x0, y, x1 - x0 + 1, 1);
    else {
      if (i[0] > x0) g.fillRect(x0, y, i[0] - x0, 1);
      if (x1 > i[1]) g.fillRect(i[1] + 1, y, x1 - i[1], 1);
    }
  }
}

/** Software RGBA framebuffer implementing Target; text calls are recorded, not rasterised. */
export class FrameBuffer implements Target {
  data: Uint8ClampedArray;
  fillStyle: string | CanvasGradient | CanvasPattern = '#000000';
  imageSmoothingEnabled = true;
  font = '';
  textAlign: CanvasTextAlign = 'start';
  textBaseline: CanvasTextBaseline = 'alphabetic';
  texts: { text: string; x: number; y: number; style: string; font: string; align: string }[] = [];
  constructor(public w: number, public h: number) {
    this.data = new Uint8ClampedArray(w * h * 4);
    for (let i = 3; i < this.data.length; i += 4) this.data[i] = 255;
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    if (![x, y, w, h].every(Number.isInteger)) throw new Error(`non-integer rect ${x},${y},${w},${h}`);
    const s = String(this.fillStyle);
    const r = parseInt(s.slice(1, 3), 16), gg = parseInt(s.slice(3, 5), 16), b = parseInt(s.slice(5, 7), 16);
    const x0 = Math.max(0, x), x1 = Math.min(this.w, x + w), y0 = Math.max(0, y), y1 = Math.min(this.h, y + h);
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const i = (yy * this.w + xx) * 4;
        this.data[i] = r; this.data[i + 1] = gg; this.data[i + 2] = b; this.data[i + 3] = 255;
      }
    }
  }
  fillText(text: string, x: number, y: number): void {
    this.texts.push({ text, x, y, style: String(this.fillStyle), font: this.font, align: this.textAlign });
  }
  px(x: number, y: number): string {
    const i = (y * this.w + x) * 4;
    return `#${hex2(this.data[i])}${hex2(this.data[i + 1])}${hex2(this.data[i + 2])}`;
  }
  /** Count pixels of an exact colour inside an optional rect. */
  count(colour: string, r?: Rect): number {
    const x0 = r?.x ?? 0, y0 = r?.y ?? 0, x1 = r ? r.x + r.w : this.w, y1 = r ? r.y + r.h : this.h;
    let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (this.px(x, y) === colour) n++;
    return n;
  }
}

/** Device-pixel canvas filling the host element. Backing store = round(css*dpr). */
export class CanvasHost {
  readonly canvas: HTMLCanvasElement;
  readonly g: CanvasRenderingContext2D;
  w = 1;
  h = 1;
  private onResize: () => void;
  constructor(private el: HTMLElement, private ctx: TestContext, private draw: (g: CanvasRenderingContext2D, w: number, h: number) => void) {
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'display:block;width:100vw;height:100vh;margin:0;padding:0;border:0;touch-action:none';
    const c = this.canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' } as CanvasRenderingContext2DSettings);
    if (!c) throw new Error('2D canvas context unavailable');
    this.g = c;
    el.appendChild(this.canvas);
    this.onResize = () => {
      this.ctx.display.width = window.innerWidth || this.ctx.display.width;
      this.ctx.display.height = window.innerHeight || this.ctx.display.height;
      this.ctx.display.dpr = window.devicePixelRatio || this.ctx.display.dpr;
      this.redraw();
    };
    window.addEventListener('resize', this.onResize);
    this.redraw();
  }
  redraw(): void {
    const dpr = this.ctx.display.dpr || 1;
    const w = Math.max(1, Math.round(this.ctx.display.width * dpr));
    const h = Math.max(1, Math.round(this.ctx.display.height * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.w = w; this.h = h;
    this.g.imageSmoothingEnabled = false;
    this.draw(this.g, w, h);
  }
  /** Pointer position in integer device pixels of the backing store. */
  toDevice(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    const sx = r.width ? this.canvas.width / r.width : 1;
    const sy = r.height ? this.canvas.height / r.height : 1;
    return { x: Math.round((e.clientX - r.left) * sx), y: Math.round((e.clientY - r.top) * sy) };
  }
  destroy(): void {
    window.removeEventListener('resize', this.onResize);
    this.canvas.remove();
  }
}
