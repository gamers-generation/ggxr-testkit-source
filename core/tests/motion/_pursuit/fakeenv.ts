// SPDX-License-Identifier: GPL-3.0-only
// Fake DOM + fake rAF clock so motion TestModules can be mounted and stepped under node (vitest).
import type { TestContext } from '../../../types';

export interface Call { name: string; args: unknown[]; canvas: number }

export interface MotionEnv {
  ctx: TestContext;
  el: any;
  logs: { event: string; data: unknown }[];
  huds: string[];
  calls: Call[];
  canvases: { width: number; height: number; id: number; removed: boolean }[];
  /** Fire one rAF callback `dtMs` after the previous one. */
  frame(dtMs: number): number;
  /** Fire n frames of dtMs each. */
  run(n: number, dtMs: number): void;
  now(): number;
  restore(): void;
}

export function installMotionEnv(
  width: number, height: number, dpr = 1, params: Record<string, unknown> = {}, hz = 60,
): MotionEnv {
  const g = globalThis as any;
  const saved = {
    document: g.document, window: g.window, Image: g.Image, ImageData: g.ImageData,
    rAF: g.requestAnimationFrame, cAF: g.cancelAnimationFrame,
  };
  const calls: Call[] = [];
  const canvases: MotionEnv['canvases'] = [];
  const mkCanvas = (): any => {
    const id = canvases.length;
    const c: any = { width: 300, height: 150, id, removed: false, style: {} };
    const gctx: any = new Proxy({ imageSmoothingEnabled: true, fillStyle: '', font: '' } as any, {
      get(t, k: string) {
        if (k in t) return t[k];
        if (k === 'createImageData') return (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
        if (k === 'measureText') return () => ({ width: 10 });
        return (...args: unknown[]) => { calls.push({ name: k, args, canvas: id }); };
      },
      set(t, k, v) { t[k] = v; return true; },
    });
    c.getContext = () => gctx;
    c.remove = () => { c.removed = true; };
    canvases.push(c);
    return c;
  };
  const win = { listeners: {} as Record<string, ((e: any) => void)[]> };
  g.document = { createElement: () => mkCanvas() };
  g.window = {
    innerWidth: width, innerHeight: height, devicePixelRatio: dpr,
    addEventListener: (t: string, f: (e: any) => void) => { (win.listeners[t] ??= []).push(f); },
    removeEventListener: (t: string, f: (e: any) => void) => { win.listeners[t] = (win.listeners[t] ?? []).filter((x) => x !== f); },
  };
  g.Image = class { decoding = ''; src = ''; async decode() {} };

  let t = 1000;
  let nextId = 1;
  const queue = new Map<number, (t: number) => void>();
  g.requestAnimationFrame = (cb: (t: number) => void) => { const id = nextId++; queue.set(id, cb); return id; };
  g.cancelAnimationFrame = (id: number) => { queue.delete(id); };
  const frame = (dtMs: number): number => {
    t += dtMs;
    const cbs = [...queue.values()];
    queue.clear();
    for (const cb of cbs) cb(t);
    return t;
  };

  const logs: MotionEnv['logs'] = [];
  const huds: string[] = [];
  const el: any = { style: {}, appendChild() {}, addEventListener() {}, removeEventListener() {} };
  const ctx: TestContext = {
    display: { width, height, dpr, hz, hdr: false, gamut: 'srgb' },
    params, media: (id) => id, mediaItems: () => [], hud: (s) => { huds.push(s); }, log: (event, data) => { logs.push({ event, data }); },
  };
  return {
    ctx, el, logs, huds, calls, canvases, frame,
    run(n, dtMs) { for (let i = 0; i < n; i++) frame(dtMs); },
    now: () => t,
    restore() {
      g.document = saved.document; g.window = saved.window; g.Image = saved.Image; g.ImageData = saved.ImageData;
      g.requestAnimationFrame = saved.rAF; g.cancelAnimationFrame = saved.cAF;
      for (const k of ['document', 'window', 'Image', 'ImageData']) if (saved[k as keyof typeof saved] === undefined) delete g[k];
    },
  };
}
