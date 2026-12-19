// SPDX-License-Identifier: GPL-3.0-only
// Minimal fake DOM so TestModules can be mounted and driven under node (vitest).
import type { DisplayInfo, TestContext } from '../../../types';

export interface FakeCanvas {
  width: number; height: number;
  style: Record<string, string>;
  puts: { data: Uint8ClampedArray; w: number; h: number }[];
  fills: { style: string; x: number; y: number; w: number; h: number }[];
  listeners: Record<string, ((e: any) => void)[]>;
  removed: boolean;
}

export interface FakeEnv {
  canvases: FakeCanvas[];
  huds: string[];
  logs: string[];
  ctx: TestContext;
  el: any;
  win: { listeners: Record<string, ((e: any) => void)[]> };
  store: Map<string, string>;
  clipboard: string[];
  restore(): void;
}

export function installFakeDom(
  width: number, height: number, dpr = 1, params: Record<string, unknown> = {},
  identity?: DisplayInfo['identity'],
): FakeEnv {
  const canvases: FakeCanvas[] = [];
  const g = globalThis as any;
  const saved = {
    document: g.document, window: g.window, ImageData: g.ImageData,
    localStorage: g.localStorage, rAF: g.requestAnimationFrame, cAF: g.cancelAnimationFrame,
  };
  const win = { listeners: {} as Record<string, ((e: any) => void)[]> };
  const mkCanvas = (): any => {
    const c: FakeCanvas = { width: 300, height: 150, style: {}, puts: [], fills: [], listeners: {}, removed: false };
    const gctx: any = {
      imageSmoothingEnabled: true, fillStyle: '', strokeStyle: '', lineWidth: 1,
      putImageData(img: any) { c.puts.push({ data: img.data, w: img.width, h: img.height }); },
      fillRect(x: number, y: number, w: number, h: number) { c.fills.push({ style: String(gctx.fillStyle), x, y, w, h }); },
      clearRect() {}, strokeRect() {},
    };
    const el: any = c;
    el.getContext = () => gctx;
    el.remove = () => { c.removed = true; };
    el.addEventListener = (t: string, f: (e: any) => void) => { (c.listeners[t] ??= []).push(f); };
    el.removeEventListener = (t: string, f: (e: any) => void) => { c.listeners[t] = (c.listeners[t] ?? []).filter((x) => x !== f); };
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width, height });
    el.setPointerCapture = () => {};
    canvases.push(c);
    return el;
  };
  const store = new Map<string, string>();
  const clipboard: string[] = [];
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  g.ImageData = class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} };
  g.document = { createElement: () => mkCanvas() };
  g.window = {
    innerWidth: width, innerHeight: height, devicePixelRatio: dpr,
    addEventListener: (t: string, f: (e: any) => void) => { (win.listeners[t] ??= []).push(f); },
    removeEventListener: (t: string, f: (e: any) => void) => { win.listeners[t] = (win.listeners[t] ?? []).filter((x) => x !== f); },
  };
  g.requestAnimationFrame = () => 1;
  g.cancelAnimationFrame = () => {};
  const huds: string[] = [];
  const logs: string[] = [];
  const el: any = { style: {}, appendChild() {}, addEventListener() {}, removeEventListener() {} };
  const ctx: TestContext = {
    display: { width, height, dpr, hz: 60, hdr: false, gamut: 'srgb', identity },
    params, media: (id) => id, mediaItems: () => [], hud: (t) => { huds.push(t); }, log: (e) => { logs.push(e); },
  };
  return {
    canvases, huds, logs, ctx, el, win, store, clipboard,
    restore() {
      g.document = saved.document; g.window = saved.window; g.ImageData = saved.ImageData;
      g.localStorage = saved.localStorage; g.requestAnimationFrame = saved.rAF; g.cancelAnimationFrame = saved.cAF;
      if (saved.document === undefined) delete g.document;
      if (saved.window === undefined) delete g.window;
      if (saved.localStorage === undefined) delete g.localStorage;
      if (saved.ImageData === undefined) delete g.ImageData;
    },
  };
}

export const SIZES: [number, number][] = [[1920, 1080], [1920, 1200], [3840, 2160]];
