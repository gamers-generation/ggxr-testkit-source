// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, TestContext, TestModule } from '../../../types';

/** +1 = next (swipe-left, tap), -1 = previous (swipe-right), 0 = not a step gesture. */
export function gestureDelta(g: Gesture): 1 | -1 | 0 {
  if (g === 'swipe-left' || g === 'tap') return 1;
  if (g === 'swipe-right') return -1;
  return 0;
}

/** Keys that step: Space / ArrowRight = next, ArrowLeft = previous. */
export function keyDelta(key: string): 1 | -1 | 0 {
  if (key === ' ' || key === 'Spacebar' || key === 'ArrowRight') return 1;
  if (key === 'ArrowLeft') return -1;
  return 0;
}

export const wrap = (i: number, n: number): number => (((i % n) + n) % n);

export interface StepConfig<S> {
  fromParams(params: Record<string, unknown>, prev: S | undefined): S;
  /** Pure: RGBA buffer of exactly w*h*4 bytes (device pixels). */
  render(w: number, h: number, s: S): Uint8ClampedArray;
  step(s: S, delta: 1 | -1): S;
  hud(s: S): string;
  /** Extra hotkeys; return the new state or null if the key is not handled. */
  hotkey?(key: string, s: S): S | null;
  /** swipe-up / swipe-down; return the new state or null. */
  vertical?(g: 'swipe-up' | 'swipe-down', s: S): S | null;
  logName: string;
}

/** Build a TestModule for a full-frame pattern with stepped state. Canvas backing store is exact device pixels. */
export function createStepModule<S>(cfg: StepConfig<S>): TestModule {
  let canvas: HTMLCanvasElement | null = null;
  let ctx: TestContext | null = null;
  let g2d: CanvasRenderingContext2D | null = null;
  let state: S | undefined;
  let dpr = 1;
  let onResize: (() => void) | null = null;

  function draw(): void {
    if (!canvas || !g2d || !ctx || state === undefined) return;
    const w = Math.max(1, Math.round(ctx.display.width * dpr));
    const h = Math.max(1, Math.round(ctx.display.height * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    g2d.imageSmoothingEnabled = false;
    g2d.putImageData(new ImageData(cfg.render(w, h, state) as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
    ctx.hud(cfg.hud(state));
  }

  function set(s: S): boolean {
    state = s;
    draw();
    ctx?.log(cfg.logName, { hud: cfg.hud(s) });
    return true;
  }

  return {
    mount(el, context) {
      ctx = context;
      dpr = context.display.dpr || 1;
      canvas = document.createElement('canvas');
      canvas.style.cssText = 'display:block;width:100vw;height:100vh;margin:0;padding:0;border:0';
      const c = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' } as CanvasRenderingContext2DSettings);
      if (!c) throw new Error('2D canvas context unavailable');
      g2d = c;
      el.appendChild(canvas);
      state = cfg.fromParams(context.params, undefined);
      onResize = () => {
        if (ctx) {
          ctx.display.width = window.innerWidth || ctx.display.width;
          ctx.display.height = window.innerHeight || ctx.display.height;
          dpr = window.devicePixelRatio || dpr;
        }
        draw();
      };
      window.addEventListener('resize', onResize);
      draw();
    },
    update(params) {
      if (state === undefined) return;
      state = cfg.fromParams(params, state);
      draw();
    },
    key(e) {
      if (e.ctrlKey || e.metaKey || e.altKey || state === undefined) return false;
      const d = keyDelta(e.key);
      if (d !== 0) return set(cfg.step(state, d));
      const n = cfg.hotkey?.(e.key, state) ?? null;
      return n === null ? false : set(n);
    },
    gesture(g) {
      if (state === undefined) return false;
      const d = gestureDelta(g);
      if (d !== 0) return set(cfg.step(state, d));
      if (g === 'swipe-up' || g === 'swipe-down') {
        const n = cfg.vertical?.(g, state) ?? null;
        return n === null ? false : set(n);
      }
      return false;
    },
    unmount() {
      if (onResize) window.removeEventListener('resize', onResize);
      onResize = null;
      canvas?.remove();
      canvas = null; g2d = null; ctx = null; state = undefined;
    },
  };
}
