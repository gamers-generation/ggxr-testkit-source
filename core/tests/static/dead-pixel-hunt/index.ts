// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { gestureDelta, keyDelta } from '../_shared/stepper';
import type { RGB3 } from '../_shared/frame';
import { PRESETS, parseHex, presetIndexForColor, presetIndexForKey, stepIndex, toHex, type RGB } from './colors';
import {
  ZOOMS, copyOrShow, exportJson, loadMarks, loupePlacement, marksSummary, pixelOf, renderField, renderLoupe,
  saveMarks, storageKey, toggleMark, type Pt,
} from './hunt';

let base: HTMLCanvasElement | null = null;
let over: HTMLCanvasElement | null = null;
let gb: CanvasRenderingContext2D | null = null;
let go: CanvasRenderingContext2D | null = null;
let ctx: TestContext | null = null;
let color: RGB = { r: 255, g: 255, b: 255 };
let loupe = false;
let host: HTMLElement | null = null;
let prevHostBg = '';
let zoomIdx = 1;
let marks: Pt[] = [];
let pos: Pt | null = null;
let msg = '';
let dpr = 1;
let key = '';
let lastHud = 0;
let prevFlags = { clear: false, exp: false };
let onResize: (() => void) | null = null;
const cleanup: (() => void)[] = [];

const dims = (): [number, number] => [
  Math.max(1, Math.round((ctx?.display.width ?? 1) * dpr)),
  Math.max(1, Math.round((ctx?.display.height ?? 1) * dpr)),
];
const rgbOf = (): RGB3 => [color.r, color.g, color.b];
/** Rings are part of the hunt: with the loupe off the field is the plain colour. */
const shownMarks = (): readonly Pt[] => (loupe ? marks : []);
const store = (): Storage | undefined => (typeof localStorage === 'undefined' ? undefined : localStorage);

function hud(force = false): void {
  if (!ctx) return;
  const now = Date.now();
  if (!force && now - lastHud < 40) return;
  lastHud = now;
  const i = presetIndexForColor(color);
  const tag = i >= 0 ? PRESETS[i].key : 'custom';
  if (!loupe) { ctx.hud(`${tag}  ${toHex(color)}  (${color.r},${color.g},${color.b})  loupe off${msg ? `  | ${msg}` : ''}`); return; }
  const p = pos ? `pixel ${pos.x},${pos.y}` : 'pixel -,-';
  ctx.hud(`${tag} ${toHex(color)}  ${ZOOMS[zoomIdx]}x  ${p}  ${marksSummary(marks)}${msg ? `  | ${msg}` : ''}`);
}

function drawBase(): void {
  if (!base || !gb) return;
  const [w, h] = dims();
  if (base.width !== w) base.width = w;
  if (base.height !== h) base.height = h;
  if (over && (over.width !== w || over.height !== h)) { over.width = w; over.height = h; }
  gb.imageSmoothingEnabled = false;
  gb.putImageData(new ImageData(renderField(w, h, rgbOf(), shownMarks()) as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
  if (host) host.style.background = toHex(color);
  base.style.cursor = loupe ? 'crosshair' : '';
}

function drawLoupe(): void {
  if (!over || !go) return;
  const [w, h] = dims();
  go.clearRect(0, 0, w, h);
  if (!loupe || !pos) return;
  const rgb = rgbOf();
  const z = ZOOMS[zoomIdx];
  const lp = renderLoupe((x, y) => (x < 0 || y < 0 || x >= w || y >= h ? null : pixelOf(rgb, marks, x, y)), pos.x, pos.y, z);
  const at = loupePlacement(w, h, pos, lp.size);
  go.imageSmoothingEnabled = false;
  go.putImageData(new ImageData(lp.data as Uint8ClampedArray<ArrayBuffer>, lp.size, lp.size), at.x, at.y);
}

function resolveKey(): void {
  const [w, h] = dims();
  key = storageKey(ctx?.display.identity?.productCode, w, h);
}

function redraw(): void { drawBase(); drawLoupe(); hud(true); }

function mark(): boolean {
  if (!pos) { msg = 'move the pointer over a pixel first'; hud(true); return true; }
  marks = toggleMark(marks, pos);
  saveMarks(store(), key, marks);
  msg = '';
  ctx?.log('mark', { marks: marks.length, at: pos });
  redraw();
  return true;
}

function clearMarks(): void {
  marks = [];
  saveMarks(store(), key, marks);
  msg = 'marks cleared';
  redraw();
}

async function exportMarks(): Promise<void> {
  const [w, h] = dims();
  const json = exportJson(ctx?.display.identity?.productCode, w, h, marks);
  const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  msg = await copyOrShow(json, marks.length, clip);
  hud(true);
}

function setColor(i: number): boolean {
  color = parseHex(PRESETS[i].hex)!;
  msg = '';
  ctx?.log('color', { hex: PRESETS[i].hex });
  redraw();
  return true;
}
function stepColor(d: 1 | -1): boolean { return setColor(stepIndex(presetIndexForColor(color), d)); }
function setLoupe(on: boolean): boolean {
  loupe = on;
  if (ctx) ctx.params.loupe = on; // a later settings change must not undo it
  msg = '';
  redraw();
  return true;
}
function stepZoom(d: number): boolean {
  zoomIdx = Math.max(0, Math.min(ZOOMS.length - 1, zoomIdx + d));
  drawLoupe(); hud(true);
  return true;
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    host = el;
    prevHostBg = el.style.background;
    dpr = context.display.dpr || 1;
    const mk = (extra: string): HTMLCanvasElement => {
      const c = document.createElement('canvas');
      c.style.cssText = `display:block;width:100vw;height:100vh;margin:0;padding:0;border:0;${extra}`;
      return c;
    };
    base = mk('touch-action:none');
    over = mk('position:fixed;left:0;top:0;pointer-events:none');
    const b = base.getContext('2d', { alpha: false, colorSpace: 'srgb' } as CanvasRenderingContext2DSettings);
    const o = over.getContext('2d', { colorSpace: 'srgb' } as CanvasRenderingContext2DSettings);
    if (!b || !o) throw new Error('2D canvas context unavailable');
    gb = b; go = o;
    el.appendChild(base);
    el.appendChild(over);
    const p = context.params;
    // Older versions saved these two actions as tick boxes: a stored `true` must not run anything.
    p.exportMarks = false;
    p.clearMarks = false;
    color = parseHex(p.color) ?? parseHex('#ffffff')!;
    loupe = p.loupe === true;
    const zi = ZOOMS.indexOf(Number(p.zoom) as (typeof ZOOMS)[number]);
    zoomIdx = zi >= 0 ? zi : 1;
    pos = null; msg = '';
    resolveKey();
    marks = loadMarks(store(), key);
    prevFlags = { clear: false, exp: false };
    const cv = base;
    const at = (e: PointerEvent): Pt => {
      const r = cv.getBoundingClientRect();
      const [w, h] = dims();
      return {
        x: Math.max(0, Math.min(w - 1, Math.floor((e.clientX - r.left) * dpr))),
        y: Math.max(0, Math.min(h - 1, Math.floor((e.clientY - r.top) * dpr))),
      };
    };
    const move = (e: PointerEvent) => { pos = at(e); drawLoupe(); hud(); };
    const down = (e: PointerEvent) => {
      pos = at(e);
      if (!loupe) return;
      if (e.pointerType === 'mouse' && (e.button === 0 || e.button === undefined)) mark();
      else { drawLoupe(); hud(true); }
    };
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerdown', down);
    cleanup.push(() => { cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerdown', down); });
    onResize = () => {
      if (ctx) {
        ctx.display.width = window.innerWidth || ctx.display.width;
        ctx.display.height = window.innerHeight || ctx.display.height;
        dpr = window.devicePixelRatio || dpr;
      }
      resolveKey();
      marks = loadMarks(store(), key);
      redraw();
    };
    window.addEventListener('resize', onResize);
    redraw();
  },

  update(params) {
    color = parseHex(params.color) ?? color;
    if (typeof params.loupe === 'boolean') loupe = params.loupe;
    const zi = ZOOMS.indexOf(Number(params.zoom) as (typeof ZOOMS)[number]);
    if (zi >= 0) zoomIdx = zi;
    const clear = params.clearMarks === true, exp = params.exportMarks === true;
    if (clear && !prevFlags.clear) clearMarks();
    if (exp && !prevFlags.exp) void exportMarks();
    prevFlags = { clear, exp };
    redraw();
  },

  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const k = e.key;
    if (k === 'l' || k === 'L') return setLoupe(!loupe);
    if (loupe && e.shiftKey && k.startsWith('Arrow')) {
      const [w, h] = dims();
      const p = pos ?? { x: w >> 1, y: h >> 1 };
      const dx = k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0;
      const dy = k === 'ArrowUp' ? -1 : k === 'ArrowDown' ? 1 : 0;
      pos = { x: Math.max(0, Math.min(w - 1, p.x + dx)), y: Math.max(0, Math.min(h - 1, p.y + dy)) };
      drawLoupe(); hud(true);
      return true;
    }
    const d = keyDelta(k);
    if (d !== 0) return stepColor(d);
    const pi = presetIndexForKey(k);
    if (pi >= 0) return setColor(pi);
    if (loupe && (k === 'm' || k === 'M' || k === 'Enter')) return mark();
    if (k === 'z' || k === 'Z') return !loupe ? setLoupe(true) : stepZoom(zoomIdx === ZOOMS.length - 1 ? -(ZOOMS.length - 1) : 1);
    if (k === 'e' || k === 'E') { void exportMarks(); return true; }
    if (k === 'C') { clearMarks(); return true; }
    if (k === 'Backspace' || k === 'Delete') {
      marks = marks.slice(0, -1); saveMarks(store(), key, marks); msg = ''; redraw();
      return true;
    }
    return false;
  },

  /** swipe-left/tap = next colour, swipe-right = previous, swipe-up = loupe on / zoom in, swipe-down = zoom out / loupe off,
   *  long-press = mark at last touch (loupe on). */
  gesture(g) {
    const d = gestureDelta(g);
    if (d !== 0) return stepColor(d);
    if (g === 'swipe-up') return loupe ? stepZoom(1) : setLoupe(true);
    if (g === 'swipe-down') return !loupe ? false : zoomIdx === 0 ? setLoupe(false) : stepZoom(-1);
    if (g === 'long-press') return loupe ? mark() : false;
    return false;
  },

  unmount() {
    if (onResize) window.removeEventListener('resize', onResize);
    onResize = null;
    for (const f of cleanup.splice(0)) f();
    base?.remove(); over?.remove();
    if (host) host.style.background = prevHostBg;
    host = null;
    base = null; over = null; gb = null; go = null; ctx = null; pos = null;
  },
};

export default mod;
