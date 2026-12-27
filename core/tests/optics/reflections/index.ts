// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, TestContext, TestModule } from '../../../types';
import { CanvasHost, clamp, grey, ptInRect, type Rect } from '../common';
import {
  POSITIONS, SHAPES, nextShape, renderReflections, shapeBounds, sizePx,
  type Pos, type RState, type Shape,
} from './geometry';
import { centredBox, clampBox, hudText, moveBox, renderStray, resizeBox, type Variant } from './stray';

/** 'stray' is the stray-light / bloom box: sized in device px, movable, and optionally inverted. The other shapes step
 *  among themselves; the box is chosen with the Shape setting. */

let isStray = false;
let variant: Variant = 'white-on-black';
let box: Rect = { x: 0, y: 0, w: 200, h: 200 };
let boxParams = '';
let host: CanvasHost | null = null;
let ctx: TestContext | null = null;
let st: RState = { shape: 'box', size: 20, pos: 'centre', level: 255 };
let last: Record<string, unknown> = {};
let drag: { dx: number; dy: number; id: number } | null = null;
let lastDragEnd = 0;

const asShape = (v: unknown): Shape => (SHAPES as readonly string[]).includes(String(v)) ? (v as Shape) : 'box';
const asPos = (v: unknown): Pos => (POSITIONS as readonly string[]).includes(String(v)) ? (v as Pos) : 'centre';
const num = (v: unknown, d: number, lo: number, hi: number): number =>
  clamp(Number.isFinite(Number(v)) ? Math.round(Number(v)) : d, lo, hi);

function readParams(p: Record<string, unknown>): void {
  const posChanged = p.pos !== last.pos;
  const shapeChanged = p.shape !== last.shape;
  st = { ...st, size: num(p.size, 20, 1, 100), level: num(p.brightness, 255, 0, 255) };
  if (shapeChanged || !('shape' in last)) st.shape = asShape(p.shape);
  if (posChanged || st.pos !== 'custom') { st.pos = asPos(p.pos); delete st.cx; delete st.cy; }
  last = { ...p };
}

const n = (v: unknown, d: number): number => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : d);

/** The box settings; needs the canvas size, so it runs once the host exists. A new width or height re-centres the box. */
function readBox(p: Record<string, unknown>): void {
  isStray = p.shape === 'stray';
  variant = p.inverse === true ? 'black-on-white' : 'white-on-black';
  const key = `${String(p.width)}x${String(p.height)}`;
  if (host && key !== boxParams) {
    boxParams = key;
    box = centredBox(clamp(n(p.width, 200), 1, 100000), clamp(n(p.height, 200), 1, 100000), host.w, host.h);
  }
}

function setBox(b: Rect): void {
  if (!host) return;
  box = clampBox(b, host.w, host.h);
  redraw();
}

function toggle(): void {
  variant = variant === 'white-on-black' ? 'black-on-white' : 'white-on-black';
  ctx?.log('variant', { variant });
  redraw();
}

function hud(): void {
  if (!host || !ctx) return;
  if (isStray) { ctx.hud(hudText(box, variant, host.w, host.h)); return; }
  const b = shapeBounds(st, host.w, host.h)[0];
  ctx.hud(`${st.shape}  S=${sizePx(host.w, host.h, st.size)}px (${st.size}%)  ${st.pos}  bbox ${b.x},${b.y} ${b.w}x${b.h}  ${grey(st.level)} (${st.level})`);
}

function redraw(): void {
  host?.redraw();
  hud();
}

function step(d: 1 | -1): void {
  st = { ...st, shape: nextShape(st.shape, d) };
  ctx?.log('shape', { shape: st.shape });
  redraw();
}

function onDown(e: PointerEvent): void {
  if (!host) return;
  const p = host.toDevice(e);
  if (isStray) {
    if (!ptInRect(p.x, p.y, box, 24)) return;
    drag = { dx: p.x - box.x, dy: p.y - box.y, id: e.pointerId };
    host.canvas.setPointerCapture?.(e.pointerId);
    e.stopPropagation();
    return;
  }
  const hit = shapeBounds(st, host.w, host.h).find((r) => ptInRect(p.x, p.y, r, 24));
  if (!hit) return;
  const cx = hit.x + hit.w / 2, cy = hit.y + hit.h / 2;
  drag = { dx: p.x - cx, dy: p.y - cy, id: e.pointerId };
  host.canvas.setPointerCapture?.(e.pointerId);
  e.stopPropagation(); // dragging wins over the host's swipe recogniser
}
function onMove(e: PointerEvent): void {
  if (!host || !drag || e.pointerId !== drag.id) return;
  const p = host.toDevice(e);
  if (isStray) { setBox({ ...box, x: p.x - drag.dx, y: p.y - drag.dy }); e.stopPropagation(); return; }
  st = { ...st, pos: 'custom', cx: p.x - drag.dx, cy: p.y - drag.dy };
  redraw();
  e.stopPropagation();
}
function onUp(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.id) return;
  drag = null;
  lastDragEnd = Date.now();
  e.stopPropagation();
  if (isStray) ctx?.log('box', { ...box, variant });
  else ctx?.log('position', { cx: st.cx, cy: st.cy });
}

function onWheel(e: WheelEvent): void {
  if (!host || !isStray) return;
  e.preventDefault();
  const d = (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 1 : 10); // wheel up = bigger; Shift = 1 px
  box = resizeBox(box, d, d, host.w, host.h);
  redraw();
}

function strayKey(e: KeyboardEvent): boolean {
  if (!host) return false;
  const s = e.shiftKey ? 10 : 1;
  const W = host.w, H = host.h;
  switch (e.key) {
    case '+': case '=': box = resizeBox(box, s, s, W, H); redraw(); return true;
    case '-': case '_': box = resizeBox(box, -s, -s, W, H); redraw(); return true;
    case 'ArrowLeft': setBox(moveBox(box, -s, 0, W, H)); return true;
    case 'ArrowRight': setBox(moveBox(box, s, 0, W, H)); return true;
    case 'ArrowUp': setBox(moveBox(box, 0, -s, W, H)); return true;
    case 'ArrowDown': setBox(moveBox(box, 0, s, W, H)); return true;
    case 'v': case 'V': case ' ': case 'Spacebar': toggle(); return true;
    case 'c': case 'C': box = centredBox(box.w, box.h, W, H); redraw(); return true;
    default: return false;
  }
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    last = {};
    boxParams = '';
    readParams(context.params);
    isStray = context.params.shape === 'stray';
    host = new CanvasHost(el, context, (g, w, h) => (isStray ? renderStray(g, w, h, box, variant) : renderReflections(g, w, h, st)));
    readBox(context.params);
    host.redraw();
    host.canvas.addEventListener('pointerdown', onDown);
    host.canvas.addEventListener('pointermove', onMove);
    host.canvas.addEventListener('pointerup', onUp);
    host.canvas.addEventListener('pointercancel', onUp);
    host.canvas.addEventListener('wheel', onWheel, { passive: false });
    hud();
  },
  update(params) { readParams(params); readBox(params); redraw(); },
  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (isStray) return strayKey(e);
    switch (e.key) {
      case ' ': case 'Spacebar': case 'ArrowRight': step(1); return true;
      case 'ArrowLeft': step(-1); return true;
      case 'p': case 'P': {
        const i = POSITIONS.indexOf(st.pos as (typeof POSITIONS)[number]);
        st = { ...st, pos: POSITIONS[(i + 1) % POSITIONS.length] };
        delete st.cx; delete st.cy;
        redraw(); return true;
      }
      case '+': case '=': st = { ...st, size: clamp(st.size + 1, 1, 100) }; redraw(); return true;
      case '-': case '_': st = { ...st, size: clamp(st.size - 1, 1, 100) }; redraw(); return true;
      case ']': st = { ...st, level: clamp(st.level + (e.shiftKey ? 10 : 1), 0, 255) }; redraw(); return true;
      case '[': st = { ...st, level: clamp(st.level - (e.shiftKey ? 10 : 1), 0, 255) }; redraw(); return true;
      default: return false;
    }
  },
  gesture(g: Gesture) {
    if (Date.now() - lastDragEnd < 400) return false; // ignore the tail of a drag
    if (isStray) {
      if (g === 'swipe-left' || g === 'swipe-right' || g === 'tap') { toggle(); return true; }
      return false;
    }
    if (g === 'swipe-left' || g === 'tap') { step(1); return true; }
    if (g === 'swipe-right') { step(-1); return true; }
    return false;
  },
  unmount() {
    host?.destroy();
    host = null; ctx = null; drag = null; last = {}; isStray = false; boxParams = '';
  },
};

export default mod;
