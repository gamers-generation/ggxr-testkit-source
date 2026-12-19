// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, TestContext, TestModule } from '../../../types';
import { CanvasHost, clamp, ptInRect, type Rect } from '../common';
import { VARIANTS, centredBox, clampBox, hudText, moveBox, renderStray, resizeBox, type Variant } from './geometry';

let host: CanvasHost | null = null;
let ctx: TestContext | null = null;
let variant: Variant = 'white-on-black';
let box: Rect = { x: 0, y: 0, w: 200, h: 200 };
let last: Record<string, unknown> = {};
let drag: { dx: number; dy: number; id: number } | null = null;
let lastDragEnd = 0;

const asVariant = (v: unknown): Variant => (VARIANTS as string[]).includes(String(v)) ? (v as Variant) : 'white-on-black';
const n = (v: unknown, d: number): number => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : d);

function apply(p: Record<string, unknown>): void {
  variant = asVariant(p.variant);
  if (!host) return;
  if (p.width !== last.width || p.height !== last.height || !('width' in last)) {
    box = centredBox(clamp(n(p.width, 200), 1, 100000), clamp(n(p.height, 200), 1, 100000), host.w, host.h);
  }
  last = { ...p };
}

function redraw(): void {
  host?.redraw();
  if (host && ctx) ctx.hud(hudText(box, variant, host.w, host.h));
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

function onDown(e: PointerEvent): void {
  if (!host) return;
  const p = host.toDevice(e);
  if (!ptInRect(p.x, p.y, box, 24)) return;
  drag = { dx: p.x - box.x, dy: p.y - box.y, id: e.pointerId };
  host.canvas.setPointerCapture?.(e.pointerId);
  e.stopPropagation();
}
function onMove(e: PointerEvent): void {
  if (!host || !drag || e.pointerId !== drag.id) return;
  const p = host.toDevice(e);
  setBox({ ...box, x: p.x - drag.dx, y: p.y - drag.dy });
  e.stopPropagation();
}
function onUp(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.id) return;
  drag = null;
  lastDragEnd = Date.now();
  e.stopPropagation();
  ctx?.log('box', { ...box, variant });
}
function onWheel(e: WheelEvent): void {
  if (!host) return;
  e.preventDefault();
  const d = (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 1 : 10); // wheel up = bigger; Shift = 1 px
  box = resizeBox(box, d, d, host.w, host.h);
  redraw();
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    last = {};
    host = new CanvasHost(el, context, (g, w, h) => renderStray(g, w, h, box, variant));
    apply(context.params);
    host.canvas.addEventListener('pointerdown', onDown);
    host.canvas.addEventListener('pointermove', onMove);
    host.canvas.addEventListener('pointerup', onUp);
    host.canvas.addEventListener('pointercancel', onUp);
    host.canvas.addEventListener('wheel', onWheel, { passive: false });
    redraw();
  },
  update(params) { apply(params); redraw(); },
  key(e) {
    if (!host || e.ctrlKey || e.metaKey || e.altKey) return false;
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
  },
  gesture(g: Gesture) {
    if (Date.now() - lastDragEnd < 400) return false;
    if (g === 'swipe-left' || g === 'swipe-right' || g === 'tap') { toggle(); return true; }
    return false;
  },
  unmount() {
    host?.destroy();
    host = null; ctx = null; drag = null; last = {};
  },
};

export default mod;
