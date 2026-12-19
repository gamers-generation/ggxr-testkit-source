// SPDX-License-Identifier: GPL-3.0-only
// Fake DOM + fake requestAnimationFrame clock so motion TestModules can be driven under node.
// Time only moves when the test calls frame()/frames()/seq().
import type { Gesture, TestContext } from '../../../types';

export interface FakeG {
  fills: { style: string; x: number; y: number; w: number; h: number }[];
  texts: { s: string; x: number; y: number; font: string; align: string }[];
  ops: number;
  measureCalls: number;
  [k: string]: unknown;
}

export interface TimingEnv {
  ctx: TestContext;
  el: any;
  g: FakeG;
  canvas: { width: number; height: number; widthSets: number; heightSets: number; removed: boolean; style: Record<string, string> };
  logs: { event: string; data: any }[];
  huds: string[];
  /** Current fake rAF time (ms). */
  readonly now: number;
  pending(): boolean;
  /** Advance time by dt and fire the pending rAF callback once. */
  frame(dt: number): void;
  frames(n: number, dt: number): void;
  /** One frame per entry, each entry is the dt for that frame. */
  seq(dts: number[]): void;
  logsOf(event: string): any[];
  fire(type: string, e?: unknown): void;
  key(k: string): boolean;
  gesture(g: Gesture): boolean;
  restore(): void;
}

export interface EnvOptions {
  width?: number; height?: number; dpr?: number; hz?: number;
  params?: Record<string, unknown>;
  identity?: import('../../../types').DisplayIdentity;
  startTime?: number;
}

export function installTimingEnv(opts: EnvOptions = {}, getMod?: () => { key?: (e: KeyboardEvent) => boolean; gesture?: (g: Gesture) => boolean }): TimingEnv {
  const width = opts.width ?? 1920;
  const height = opts.height ?? 1080;
  const dpr = opts.dpr ?? 1;
  const gl = globalThis as any;
  const saved = { document: gl.document, window: gl.window, raf: gl.requestAnimationFrame, caf: gl.cancelAnimationFrame };

  const g: FakeG = { fills: [], texts: [], ops: 0, measureCalls: 0, fillStyle: '', imageSmoothingEnabled: true };
  const noop = () => { g.ops++; };
  Object.assign(g, {
    fillRect(x: number, y: number, w: number, h: number) { g.ops++; g.fills.push({ style: String(g.fillStyle), x, y, w, h }); },
    fillText(s: string, x: number, y: number) { g.ops++; g.texts.push({ s, x, y, font: String(g.font ?? ''), align: String(g.textAlign ?? 'left') }); },
    measureText() { g.measureCalls++; return { width: 0 }; },
    clearRect: noop, strokeRect: noop, beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
    arc: noop, fill: noop, stroke: noop, save: noop, restore: noop, translate: noop, rect: noop,
    setLineDash: noop,
  });
  const canvas = {
    _w: 300, _h: 150, widthSets: 0, heightSets: 0, removed: false, style: {} as Record<string, string>,
    get width() { return this._w; }, set width(v: number) { this._w = v; this.widthSets++; },
    get height() { return this._h; }, set height(v: number) { this._h = v; this.heightSets++; },
    getContext: () => g,
    remove() { this.removed = true; },
  };
  const winL: Record<string, ((e: any) => void)[]> = {};
  gl.document = { createElement: () => canvas };
  gl.window = {
    innerWidth: width, innerHeight: height, devicePixelRatio: dpr,
    addEventListener: (t: string, f: (e: any) => void) => { (winL[t] ??= []).push(f); },
    removeEventListener: (t: string, f: (e: any) => void) => { winL[t] = (winL[t] ?? []).filter((x) => x !== f); },
  };
  let cb: ((t: number) => void) | null = null;
  let now = opts.startTime ?? 1000;
  gl.requestAnimationFrame = (f: (t: number) => void) => { cb = f; return 1; };
  gl.cancelAnimationFrame = () => { cb = null; };

  const logs: TimingEnv['logs'] = [];
  const huds: string[] = [];
  const ctx: TestContext = {
    display: { width, height, dpr, hz: opts.hz ?? 60, hdr: false, gamut: 'srgb', identity: opts.identity },
    params: opts.params ?? {}, media: (id) => id, mediaItems: () => [],
    hud: (t) => { huds.push(t); },
    log: (event, data) => { logs.push({ event, data }); },
  };
  const env: TimingEnv = {
    ctx, el: { style: {}, appendChild() {}, addEventListener() {}, removeEventListener() {} },
    g, canvas, logs, huds,
    get now() { return now; },
    pending: () => cb !== null,
    frame(dt) { now += dt; const f = cb; cb = null; if (f) f(now); },
    frames(n, dt) { for (let i = 0; i < n; i++) env.frame(dt); },
    seq(dts) { for (const d of dts) env.frame(d); },
    logsOf: (event) => logs.filter((l) => l.event === event).map((l) => l.data),
    fire(type, e) { for (const f of winL[type] ?? []) f(e); },
    key: (k) => getMod?.().key?.({ key: k } as KeyboardEvent) ?? false,
    gesture: (gs) => getMod?.().gesture?.(gs) ?? false,
    restore() {
      gl.document = saved.document; gl.window = saved.window;
      gl.requestAnimationFrame = saved.raf; gl.cancelAnimationFrame = saved.caf;
      if (saved.document === undefined) delete gl.document;
      if (saved.window === undefined) delete gl.window;
      if (saved.raf === undefined) delete gl.requestAnimationFrame;
      if (saved.caf === undefined) delete gl.cancelAnimationFrame;
    },
  };
  return env;
}
