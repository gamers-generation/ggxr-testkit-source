// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { gestureDelta, keyDelta } from '../_shared/stepper';
import {
  PRESETS, nextIndex, parseHex, presetIndexForColor, presetIndexForKey, prevIndex, toHex,
  type RGB,
} from './colors';

/** Minimal slice of CanvasRenderingContext2D used for painting (mockable). */
export interface PaintTarget {
  fillStyle: string | CanvasGradient | CanvasPattern;
  imageSmoothingEnabled: boolean;
  fillRect(x: number, y: number, w: number, h: number): void;
}

/** Fill the whole backing store (w x h device pixels) with the exact colour. */
export function paint(g: PaintTarget, w: number, h: number, rgb: RGB): void {
  g.imageSmoothingEnabled = false;
  g.fillStyle = toHex(rgb);
  g.fillRect(0, 0, w, h);
}

let canvas: HTMLCanvasElement | null = null;
let host: HTMLElement | null = null;
let ctx: TestContext | null = null;
let g2d: CanvasRenderingContext2D | null = null;
let current: RGB = { r: 255, g: 0, b: 0 };
let prevHostBg = '';
let dpr = 1;
let onResize: (() => void) | null = null;

function describe(c: RGB): string {
  const i = presetIndexForColor(c);
  const tag = i >= 0 ? PRESETS[i].key : 'custom';
  return `${tag}  ${toHex(c)}  (${c.r},${c.g},${c.b})`;
}

function render(): void {
  if (!canvas || !g2d || !host || !ctx) return;
  const w = Math.max(1, Math.round(ctx.display.width * dpr));
  const h = Math.max(1, Math.round(ctx.display.height * dpr));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  paint(g2d, canvas.width, canvas.height, current);
  host.style.background = toHex(current);
  ctx.hud(describe(current));
}

function setColor(c: RGB): void {
  current = c;
  render();
}

/** Step the preset list; a custom (non-preset) colour starts from the first / last preset. */
export function stepIndex(cur: number, d: 1 | -1): number {
  if (cur < 0) return d > 0 ? 0 : PRESETS.length - 1;
  return d > 0 ? nextIndex(cur) : prevIndex(cur);
}

function stepBy(d: 1 | -1): boolean {
  const idx = stepIndex(presetIndexForColor(current), d);
  setColor(parseHex(PRESETS[idx].hex)!);
  ctx?.log('color', { hex: PRESETS[idx].hex });
  return true;
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    host = el;
    prevHostBg = el.style.background;
    dpr = context.display.dpr || 1;
    canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100vw;height:100vh;margin:0;padding:0;border:0';
    const c = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' } as CanvasRenderingContext2DSettings);
    if (!c) throw new Error('2D canvas context unavailable');
    g2d = c;
    el.appendChild(canvas);
    current = parseHex(context.params.color) ?? parseHex('#ff0000')!;
    onResize = () => {
      if (ctx) {
        ctx.display.width = window.innerWidth || ctx.display.width;
        ctx.display.height = window.innerHeight || ctx.display.height;
        dpr = window.devicePixelRatio || dpr;
      }
      render();
    };
    window.addEventListener('resize', onResize);
    render();
  },

  update(params) {
    const c = parseHex(params.color);
    if (c) setColor(c);
  },

  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const d = keyDelta(e.key);
    if (d !== 0) return stepBy(d);
    const idx = presetIndexForKey(e.key);
    if (idx < 0) return false;
    setColor(parseHex(PRESETS[idx].hex)!);
    ctx?.log('color', { hex: PRESETS[idx].hex });
    return true;
  },

  /** swipe-left / tap = next colour, swipe-right = previous colour. */
  gesture(g) {
    const d = gestureDelta(g);
    return d === 0 ? false : stepBy(d);
  },

  unmount() {
    if (onResize) window.removeEventListener('resize', onResize);
    onResize = null;
    canvas?.remove();
    if (host) host.style.background = prevHostBg;
    canvas = null; g2d = null; host = null; ctx = null;
  },
};

export default mod;
