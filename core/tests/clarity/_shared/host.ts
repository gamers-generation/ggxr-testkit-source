// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, TestContext, TestModule } from '../../../types';
import { drawOps, type Ctx2D, type Layer, type Op } from './ops';

/** Device-pixel size of the backing store for a CSS size and dpr. */
export function backing(cssW: number, cssH: number, dpr: number): { w: number; h: number } {
  return { w: Math.max(1, Math.round(cssW * dpr)), h: Math.max(1, Math.round(cssH * dpr)) };
}

/** Next/previous view index with wrap-around. */
export function stepView(cur: number, delta: number, count: number): number {
  return (((cur + delta) % count) + count) % count;
}

/** Map a keyboard event to a view delta (+1 next, -1 previous, 0 none). */
export function keyDelta(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): number {
  if (e.ctrlKey || e.metaKey || e.altKey) return 0;
  if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'Spacebar') return 1;
  if (e.key === 'ArrowLeft') return -1;
  return 0;
}

/** Map a gesture to a view delta: swipe-left/tap = next, swipe-right = previous. */
export function gestureDelta(g: Gesture): number {
  if (g === 'swipe-left' || g === 'tap') return 1;
  if (g === 'swipe-right') return -1;
  return 0;
}

export interface CanvasTestDef {
  /** Number of stepped views (default 1). */
  views?: (params: Record<string, unknown>) => number;
  /** Pure layout: ops for a w x h device-pixel surface. Returns HUD text via `hud`. */
  layout(w: number, h: number, view: number, params: Record<string, unknown>): { ops: Op[]; hud: string };
  /** Background colour painted before the ops. */
  background?(view: number, params: Record<string, unknown>): string;
  /** Async asset loading (decoded images) at mount. */
  load?(): Promise<Record<string, CanvasImageSource>>;
  /** Extra key handling (return true if handled). `set` merges params and re-renders. */
  onKey?(e: KeyboardEvent, api: { params: Record<string, unknown>; set(p: Record<string, unknown>): void; view: number }): boolean;
  /** Extra gesture handling, tried after the stepped-view handling. */
  onGesture?(g: Gesture, api: { params: Record<string, unknown>; set(p: Record<string, unknown>): void; view: number }): boolean;
}

/** Shared canvas boilerplate: backing store = round(css*dpr), no smoothing, alpha:false, srgb. */
export function createCanvasTest(def: CanvasTestDef): TestModule {
  let canvas: HTMLCanvasElement | null = null;
  let g2d: CanvasRenderingContext2D | null = null;
  let host: HTMLElement | null = null;
  let ctx: TestContext | null = null;
  let params: Record<string, unknown> = {};
  let images: Record<string, CanvasImageSource> = {};
  let view = 0;
  let dpr = 1;
  let onResize: (() => void) | null = null;
  const layers: HTMLCanvasElement[] = [];
  let layerIndex = 0;

  const makeLayer = (w: number, h: number): Layer | null => {
    let c = layers[layerIndex];
    if (!c) { c = document.createElement('canvas'); layers[layerIndex] = c; }
    layerIndex++;
    c.width = w; c.height = h;
    const lg = c.getContext('2d'); // alpha:true => grayscale text antialiasing
    if (!lg) return null;
    lg.imageSmoothingEnabled = false;
    return { canvas: c, ctx: lg as Ctx2D };
  };

  const count = () => Math.max(1, def.views?.(params) ?? 1);

  const render = () => {
    if (!canvas || !g2d || !ctx) return;
    const { w, h } = backing(ctx.display.width, ctx.display.height, dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    view = stepView(view, 0, count());
    const { ops, hud } = def.layout(w, h, view, params);
    g2d.imageSmoothingEnabled = false;
    g2d.setTransform(1, 0, 0, 1, 0, 0);
    g2d.fillStyle = def.background?.(view, params) ?? '#000000';
    g2d.fillRect(0, 0, w, h);
    layerIndex = 0;
    drawOps(g2d, ops, w, h, { images, makeLayer });
    ctx.hud(`${hud}  |  ${w}x${h} device px @ dpr ${dpr}`);
  };

  const api = () => ({
    params, view,
    set(p: Record<string, unknown>) { params = { ...params, ...p }; render(); },
  });

  const go = (delta: number): boolean => {
    const n = count();
    if (delta === 0 || n < 2) return false;
    view = stepView(view, delta, n);
    ctx?.log('view', { view });
    render();
    return true;
  };

  return {
    async mount(el, context) {
      ctx = context; host = el; params = { ...context.params }; view = 0;
      dpr = context.display.dpr || 1;
      canvas = document.createElement('canvas');
      canvas.style.cssText = 'display:block;width:100vw;height:100vh;margin:0;padding:0;border:0';
      const c = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' } as CanvasRenderingContext2DSettings);
      if (!c) throw new Error('2D canvas context unavailable');
      g2d = c;
      el.appendChild(canvas);
      onResize = () => {
        if (ctx) {
          ctx.display.width = window.innerWidth || ctx.display.width;
          ctx.display.height = window.innerHeight || ctx.display.height;
          dpr = window.devicePixelRatio || dpr;
        }
        render();
      };
      window.addEventListener('resize', onResize);
      if (def.load) images = await def.load();
      render();
    },
    update(p) { params = { ...params, ...p }; render(); },
    key(e) {
      if (def.onKey?.(e, api())) return true;
      return go(keyDelta(e));
    },
    gesture(gs) {
      if (go(gestureDelta(gs))) return true;
      return def.onGesture?.(gs, api()) ?? false;
    },
    unmount() {
      if (onResize) window.removeEventListener('resize', onResize);
      onResize = null;
      canvas?.remove();
      canvas = null; g2d = null; host = null; ctx = null; images = {}; layers.length = 0;
    },
  };
}

/** Decode an image from a (data:/blob:) URL. */
export async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = 'sync';
  img.src = url;
  await img.decode();
  return img;
}
