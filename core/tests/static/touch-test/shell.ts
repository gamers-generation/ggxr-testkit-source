// SPDX-License-Identifier: GPL-3.0-only
// What both Touchscreen views share: a device-pixel canvas, the status box, the movable hold-to-close button, the plain
// message for a display without touch, and the Android edge-swipe request.
import type { TestContext } from '../../../types';
import { NO_TOUCH_MESSAGE } from '../../touch';

export const HOLD_MS = 1000;
/** A finger that moves this far on Close is moving the button, not holding it. */
export const DRAG_PX = 12;
const BTN_W = 112, BTN_H = 56;

/** Where Close was dragged to; kept while switching views. */
let buttonAt: { x: number; y: number } | null = null;
export const resetCloseButton = (): void => { buttonAt = null; };

export interface Shell {
  canvas: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  w: number; h: number; dpr: number;
  setStatus(text: string): void;
  /** Fade the status box while a finger is down, so the cells under it can be seen. */
  dim(on: boolean): void;
  remove(): void;
}

interface Native { isNativePlatform?(): boolean; Plugins?: { DisplayModes?: { setEdgeExclusion?(o: { on: boolean }): Promise<unknown> } } }
const win = (): { Capacitor?: Native; GGXROutput?: unknown } => window as unknown as { Capacitor?: Native; GGXROutput?: unknown };
export const onAndroid = (): boolean => !!win().Capacitor?.isNativePlatform?.();
/** On an Android second screen: Android does not say whether it has touch. */
export const SECOND_SCREEN_HINT = 'If nothing happens when you touch this screen, it has no touchscreen: swap displays or go back.';
export const onSecondScreen = (): boolean => !!win().GGXROutput;
function edgeExclusion(on: boolean): void {
  if (!onAndroid()) return;
  try { void win().Capacitor?.Plugins?.DisplayModes?.setEdgeExclusion?.({ on })?.catch(() => undefined); } catch { /* older shell */ }
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, css: string): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  el.className = cls;
  el.style.cssText = css;
  return el;
};

/** The Close button: press and hold 1 s to close, drag to move. */
function closeButton(close: () => void): { el: HTMLButtonElement; stop(): void } {
  const el = make('button', 'touch-close', 'position:fixed;z-index:5;box-sizing:border-box;padding:0;touch-action:none;user-select:none;cursor:pointer;'
    + `width:${BTN_W}px;height:${BTN_H}px;border-radius:12px;border:2px solid #eceef2;color:#fff;font:600 16px/1.2 system-ui,sans-serif`);
  el.type = 'button';
  const clampX = (x: number): number => Math.min(Math.max(0, x), window.innerWidth - BTN_W);
  const clampY = (y: number): number => Math.min(Math.max(0, y), window.innerHeight - BTN_H);
  const place = (x: number, y: number): void => { el.style.left = `${clampX(x)}px`; el.style.top = `${clampY(y)}px`; };
  const at = buttonAt ?? { x: (window.innerWidth - BTN_W) / 2, y: window.innerHeight * 0.1 };
  place(at.x, at.y);
  const idle = (): void => { el.textContent = 'Hold to close'; el.style.background = '#283e98'; el.style.transition = 'none'; };
  idle();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let press: { id: number; x: number; y: number; left: number; top: number; dragging: boolean } | null = null;
  const stop = (): void => { clearTimeout(timer); timer = undefined; idle(); };
  el.addEventListener('pointerdown', (e: PointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    if (press) return;
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, left: parseFloat(el.style.left), top: parseFloat(el.style.top), dragging: false };
    try { el.setPointerCapture(e.pointerId); } catch { /* already gone */ }
    el.textContent = 'Keep holding';
    el.style.transition = `background-color ${HOLD_MS}ms linear`;
    el.style.background = '#8a9cf0';
    timer = setTimeout(() => { timer = undefined; press = null; close(); }, HOLD_MS);
  });
  el.addEventListener('pointermove', (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return;
    const dx = e.clientX - press.x, dy = e.clientY - press.y;
    if (!press.dragging && Math.hypot(dx, dy) <= DRAG_PX) return;
    if (!press.dragging) { press.dragging = true; stop(); el.textContent = 'Moving'; }
    place(press.left + dx, press.top + dy);
    buttonAt = { x: parseFloat(el.style.left), y: parseFloat(el.style.top) };
  });
  const end = (e: PointerEvent): void => { if (press && e.pointerId === press.id) { press = null; stop(); } };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el.addEventListener(type, end);
  return { el, stop: () => { press = null; stop(); } };
}

/**
 * Build the view. Without a touchscreen it shows the plain message (and Close) and returns null.
 */
export function mountShell(root: HTMLElement, ctx: TestContext): { shell: Shell | null; remove(): void } {
  const button = closeButton(() => ctx.close?.());
  if (ctx.display.touch === false) {
    const msg = make('div', 'touch-message', 'position:fixed;left:8%;right:8%;top:40%;text-align:center;color:#eceef2;font:400 24px/1.5 system-ui,sans-serif;white-space:pre-line');
    msg.textContent = `${NO_TOUCH_MESSAGE}\nPress Esc, or Y on a controller, to go back.`;
    root.appendChild(msg);
    root.appendChild(button.el);
    return { shell: null, remove: () => { button.stop(); msg.remove(); button.el.remove(); } };
  }
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth, h = window.innerHeight;
  const canvas = make('canvas', 'touch-surface', `position:fixed;left:0;top:0;width:${w}px;height:${h}px;touch-action:none`);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d') as CanvasRenderingContext2D;
  g.imageSmoothingEnabled = false;
  const status = make('div', 'touch-status', 'position:fixed;left:50%;bottom:10%;transform:translateX(-50%);z-index:4;pointer-events:none;box-sizing:border-box;width:max-content;max-width:90%;'
    + 'padding:8px 16px;border-radius:8px;background:rgba(0,0,0,.82);color:#fff;font:500 16px/1.5 system-ui,sans-serif;text-align:center;white-space:pre-line');
  root.appendChild(canvas);
  root.appendChild(status);
  root.appendChild(button.el);
  const hint = onSecondScreen() ? make('div', 'touch-hint', 'position:fixed;left:8%;right:8%;top:40%;z-index:4;pointer-events:none;text-align:center;color:#eceef2;font:400 18px/1.5 system-ui,sans-serif') : null;
  if (hint) {
    hint.textContent = SECOND_SCREEN_HINT;
    root.appendChild(hint);
    window.addEventListener('pointerdown', () => hint.remove(), { once: true, capture: true });
  }
  edgeExclusion(true);
  const remove = (): void => { button.stop(); edgeExclusion(false); canvas.remove(); status.remove(); hint?.remove(); button.el.remove(); };
  return {
    remove,
    shell: {
      canvas, g, w, h, dpr, remove,
      setStatus: (text) => { if (status.textContent !== text) status.textContent = text; },
      dim: (on) => { status.style.opacity = on ? '0.3' : '1'; },
    },
  };
}
