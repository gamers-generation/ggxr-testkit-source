// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { rgbToCss } from '../_shared/css';
import { Fixer, clampRate, DEFAULT_RATE } from './fixer';

let canvas: HTMLCanvasElement | null = null;
let ctx: TestContext | null = null;
let g2d: CanvasRenderingContext2D | null = null;
let fx: Fixer | null = null;
let raf = 0;
let last = 0;
let lastHudAt = 0;
let lastKey = '';
let dpr = 1;
let onResize: (() => void) | null = null;
const cleanup: (() => void)[] = [];

const num = (v: unknown, d: number): number => (Number.isFinite(Number(v)) && v !== '' && v !== null && v !== undefined ? Number(v) : d);

function size(): [number, number] {
  return [Math.max(1, Math.round((ctx?.display.width ?? 1) * dpr)), Math.max(1, Math.round((ctx?.display.height ?? 1) * dpr))];
}

function draw(): void {
  if (!canvas || !g2d || !fx || !ctx) return;
  const [w, h] = size();
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  if (fx.W !== w || fx.H !== h) fx.setScreen(w, h);
  g2d.imageSmoothingEnabled = false;
  for (const r of fx.rects()) {
    g2d.fillStyle = rgbToCss(r.rgb);
    g2d.fillRect(r.x, r.y, r.w, r.h);
  }
}

function hud(force = false, now = performance.now()): void {
  if (!fx || !ctx) return;
  if (!force && now - lastHudAt < 250) return;
  lastHudAt = now;
  ctx.hud(fx.hud());
}

function loop(now: number): void {
  raf = requestAnimationFrame(loop);
  if (!fx) return;
  const dt = last ? now - last : 0;
  last = now;
  fx.tick(dt);
  const key = `${fx.index}|${fx.rect.x},${fx.rect.y},${fx.rect.w},${fx.rect.h}|${fx.fullscreen}|${fx.finished}`;
  if (key !== lastKey) { lastKey = key; draw(); }
  hud(false, now);
}

function dirty(): void { lastKey = ''; draw(); hud(true); }

function devPos(e: PointerEvent): [number, number] {
  const b = canvas!.getBoundingClientRect();
  return [Math.round((e.clientX - b.left) * dpr), Math.round((e.clientY - b.top) * dpr)];
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    dpr = context.display.dpr || 1;
    canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100vw;height:100vh;margin:0;padding:0;border:0;touch-action:none;cursor:crosshair';
    const c = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' } as CanvasRenderingContext2DSettings);
    if (!c) throw new Error('2D canvas context unavailable');
    g2d = c;
    el.appendChild(canvas);
    const [w, h] = size();
    const p = context.params;
    fx = new Fixer(w, h, {
      rate: clampRate(num(p.rate, DEFAULT_RATE)), minutes: num(p.minutes, 10),
      size: num(p.patchSize, 200), fullscreen: p.fullscreen === true,
    });
    last = 0; lastKey = '';
    const cv = canvas;
    const down = (e: PointerEvent) => { const [x, y] = devPos(e); fx?.pointerDown(x, y); try { cv.setPointerCapture(e.pointerId); } catch { /* ignore */ } dirty(); };
    const move = (e: PointerEvent) => { if (fx?.dragging) { const [x, y] = devPos(e); fx.pointerMove(x, y); dirty(); } };
    const up = () => { fx?.pointerUp(); };
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cleanup.push(() => { cv.removeEventListener('pointerdown', down); cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); cv.removeEventListener('pointercancel', up); });
    onResize = () => {
      if (ctx) {
        ctx.display.width = window.innerWidth || ctx.display.width;
        ctx.display.height = window.innerHeight || ctx.display.height;
        dpr = window.devicePixelRatio || dpr;
      }
      dirty();
    };
    window.addEventListener('resize', onResize);
    draw();
    hud(true);
    raf = requestAnimationFrame(loop);
  },

  update(params) {
    if (!fx) return;
    fx.setOptions({
      rate: params.rate !== undefined ? clampRate(num(params.rate, DEFAULT_RATE)) : undefined,
      minutes: params.minutes !== undefined ? num(params.minutes, 10) : undefined,
      size: params.patchSize !== undefined ? num(params.patchSize, 200) : undefined,
      fullscreen: typeof params.fullscreen === 'boolean' ? params.fullscreen : undefined,
    });
    dirty();
  },

  key(e) {
    if (!fx || e.ctrlKey || e.metaKey || e.altKey) return false;
    const step = e.shiftKey ? 10 : 1;
    const k = e.key;
    if (k === 'ArrowLeft') fx.nudge(-step, 0);
    else if (k === 'ArrowRight') fx.nudge(step, 0);
    else if (k === 'ArrowUp') fx.nudge(0, -step);
    else if (k === 'ArrowDown') fx.nudge(0, step);
    else if (k === '+' || k === '=') fx.resizeBy(10);
    else if (k === '-' || k === '_') fx.resizeBy(-10);
    else if (k === 'f' || k === 'F') fx.toggleFullscreen();
    else if (k === ' ' || k === 'Spacebar') fx.togglePause();
    else if (k === 'r' || k === 'R') fx.restart();
    else return false;
    dirty();
    return true;
  },

  /** swipe-up = grow, swipe-down = shrink, long-press = toggle full screen. Taps drag via pointer events. */
  gesture(g) {
    if (!fx) return false;
    if (g === 'swipe-up') fx.resizeBy(40);
    else if (g === 'swipe-down') fx.resizeBy(-40);
    else if (g === 'long-press') fx.toggleFullscreen();
    else return false;
    dirty();
    return true;
  },

  unmount() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (onResize) window.removeEventListener('resize', onResize);
    onResize = null;
    for (const f of cleanup.splice(0)) f();
    canvas?.remove();
    canvas = null; g2d = null; ctx = null; fx = null;
  },
};

export default mod;
