// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, TestContext, TestModule } from '../../../types';
import { CanvasHost, clamp, grey, ptInRect } from '../common';
import {
  POSITIONS, SHAPES, nextShape, renderReflections, shapeBounds, sizePx,
  type Pos, type RState, type Shape,
} from './geometry';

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

function hud(): void {
  if (!host || !ctx) return;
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
  st = { ...st, pos: 'custom', cx: p.x - drag.dx, cy: p.y - drag.dy };
  redraw();
  e.stopPropagation();
}
function onUp(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.id) return;
  drag = null;
  lastDragEnd = Date.now();
  e.stopPropagation();
  ctx?.log('position', { cx: st.cx, cy: st.cy });
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    last = {};
    readParams(context.params);
    host = new CanvasHost(el, context, (g, w, h) => renderReflections(g, w, h, st));
    host.canvas.addEventListener('pointerdown', onDown);
    host.canvas.addEventListener('pointermove', onMove);
    host.canvas.addEventListener('pointerup', onUp);
    host.canvas.addEventListener('pointercancel', onUp);
    hud();
  },
  update(params) { readParams(params); redraw(); },
  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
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
    if (g === 'swipe-left' || g === 'tap') { step(1); return true; }
    if (g === 'swipe-right') { step(-1); return true; }
    return false;
  },
  unmount() {
    host?.destroy();
    host = null; ctx = null; drag = null; last = {};
  },
};

export default mod;
