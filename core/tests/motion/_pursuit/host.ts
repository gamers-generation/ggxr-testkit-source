// SPDX-License-Identifier: GPL-3.0-only
// Shared canvas + frame-clock host for the pursuit family. Timing comes only from rAF via core/runner/frameclock.
import type { Gesture, TestContext, TestModule } from '../../../types';
import { IntervalWindow, startFrameClock, type FrameClock, type FrameSample } from '../../../runner/frameclock';
import { PhaseLock } from '../_timing/phase';
import { formatHz, hzMismatch, stripHeight } from './math';

export interface FrameInfo {
  frame: number;
  t: number;            // rAF timestamp (ms)
  dt: number;           // ms since previous frame
  mt: number;           // motion time (ms), excludes paused time
  hz: number;           // Hz used for locked stepping (measured once available, else reported)
  measuredHz: number;   // 0 until enough frames have been seen
  mismatch: boolean;    // measured differs from reported by > 1%
  paused: boolean;
  /** Phase-locked frame index since ctx.startAtMs (0 before it). Undefined when no shared start is set. */
  idx?: number;
}

export interface Surface { canvas: HTMLCanvasElement; g: CanvasRenderingContext2D }

export interface SceneEnv {
  g: CanvasRenderingContext2D;
  w: number; h: number; dpr: number;
  params: Record<string, unknown>;
  badge: HTMLImageElement | null;
  ctx: TestContext;
  makeSurface(w: number, h: number): Surface;
  /** Repaint the bottom readout strip now. */
  drawStrip(): void;
}

export interface SceneApi {
  params: Record<string, unknown>;
  set(p: Record<string, unknown>): void;
  readonly paused: boolean;
  togglePause(): void;
}

export interface Scene {
  /** Called on mount, resize, param change and un-pause: must repaint everything. */
  layout(env: SceneEnv, f: FrameInfo): void;
  /** Called once per rAF frame while not paused. No allocations here. */
  frame(env: SceneEnv, f: FrameInfo): void;
  /** Called when the Hz used for locking changes. */
  hzChanged?(hz: number, f: FrameInfo, env: SceneEnv): void;
  /** Text lines for the strip (max 2) plus the HUD string. Called about 4 times a second. */
  readout(f: FrameInfo): { hud: string; lines: string[] };
  logData(f: FrameInfo): unknown;
  key?(e: KeyboardEvent, api: SceneApi): boolean;
  gesture?(g: Gesture, api: SceneApi): boolean;
}

export interface MotionDef {
  logEvent: string;
  badgeUrl?: string;
  create(): Scene;
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = 'sync';
  img.src = url;
  await img.decode();
  return img;
}

export const READOUT_MS = 250;
export const LOG_MS = 1000;
const WARMUP_SAMPLES = 60;
/** Intervals in the first GRACE_MS (and first GRACE_FRAMES frames) are window-startup hitches: not counted, not used for Hz. */
export const GRACE_MS = 1000;
export const GRACE_FRAMES = 30;

export function createMotionTest(def: MotionDef): TestModule {
  let canvas: HTMLCanvasElement | null = null;
  let g2d: CanvasRenderingContext2D | null = null;
  let ctx: TestContext | null = null;
  let scene: Scene | null = null;
  let clock: FrameClock | null = null;
  let params: Record<string, unknown> = {};
  let badge: HTMLImageElement | null = null;
  let dpr = 1;
  let w = 1, h = 1;
  let paused = false;
  let onResize: (() => void) | null = null;
  let win = new IntervalWindow(480);
  let mt = 0;
  let periodMs = 0;
  let startT = Number.NaN;
  let phase = new PhaseLock(undefined);
  let pausedMs = 0, pausedFrames = 0, anchored = false;
  let lastReadout = -Infinity, lastLog = -Infinity, lastHzUpdate = -Infinity;
  let lines: string[] = [];
  let warn = false;
  const info: FrameInfo = { frame: 0, t: 0, dt: 0, mt: 0, hz: 60, measuredHz: 0, mismatch: false, paused: false };

  const env: SceneEnv = {
    get g() { return g2d!; },
    get w() { return w; }, get h() { return h; }, get dpr() { return dpr; },
    get params() { return params; },
    get badge() { return badge; },
    get ctx() { return ctx!; },
    makeSurface(sw, sh) {
      const c = document.createElement('canvas');
      c.width = sw; c.height = sh;
      const g = c.getContext('2d');
      if (!g) throw new Error('2D canvas context unavailable');
      g.imageSmoothingEnabled = false;
      return { canvas: c, g };
    },
    drawStrip() { drawStrip(); },
  };

  function drawStrip(): void {
    const g = g2d;
    if (!g) return;
    const sh = stripHeight(h);
    const y = h - sh;
    g.imageSmoothingEnabled = false;
    g.fillStyle = '#000000';
    g.fillRect(0, y, w, sh);
    const fs = Math.max(11, Math.min(32, Math.floor((sh - 6) / 3.75)));
    g.font = `${fs}px monospace`;
    g.textBaseline = 'top';
    const lh = Math.round(fs * 1.25);
    const maxLines = Math.max(1, Math.floor((sh - 4) / lh));
    for (let i = 0; i < lines.length && i < maxLines; i++) {
      g.fillStyle = warn && i === 0 ? '#ffb000' : '#dddddd';
      g.fillText(lines[i], 8, y + 4 + i * lh);
    }
  }

  function doLayout(): void {
    if (!canvas || !g2d || !ctx || !scene) return;
    w = Math.max(1, Math.round(ctx.display.width * dpr));
    h = Math.max(1, Math.round(ctx.display.height * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    g2d.imageSmoothingEnabled = false;
    info.paused = paused;
    scene.layout(env, info);
    refreshReadout();
  }

  function refreshReadout(): void {
    if (!ctx || !scene) return;
    const r = scene.readout(info);
    const hzLine = info.measuredHz > 0
      ? `Measured ${formatHz(info.measuredHz)} Hz (reported ${formatHz(ctx.display.hz)})` +
        (info.mismatch ? '  WARNING: differs from reported Hz by more than 1%' : '')
      : `Measuring refresh rate... using ${formatHz(info.hz)} Hz meanwhile`;
    warn = info.mismatch;
    lines = [hzLine + (paused ? '  [PAUSED]' : ''), ...r.lines];
    drawStrip();
    ctx.hud(`${r.hud}  |  ${formatHz(info.measuredHz)} Hz${paused ? '  [PAUSED]' : ''}  |  ${w}x${h} device px @ dpr ${dpr}`);
  }

  function setParams(p: Record<string, unknown>): void {
    params = { ...params, ...p };
    doLayout();
  }

  const api: SceneApi = {
    get params() { return params; },
    set: setParams,
    get paused() { return paused; },
    togglePause() { paused = !paused; ctx?.log('pause', { paused }); doLayout(); },
  };

  function onFrame(s: FrameSample): void {
    if (!ctx || !scene) return;
    if (Number.isNaN(startT)) startT = s.t;
    const warm = s.t - startT >= GRACE_MS && s.frame >= GRACE_FRAMES;
    if (s.dt > 0) {
      if (warm) win.push(s.dt, s.frame);
      if (warm && periodMs > 0 && s.dt > periodMs * 1.5) {
        ctx.log('missed', { frame: s.frame, dt: s.dt, skipped: Math.round(s.dt / periodMs) - 1 });
      }
      if (!paused) mt += s.dt;
      else { pausedMs += s.dt; pausedFrames++; }
    }
    if (phase.active) {
      // Shared t=0: motion time and frame index come from the clock, not from per-frame accumulation.
      const period = periodMs > 0 ? periodMs : 1000 / info.hz;
      if (!anchored || (periodMs > 0 && !phase.measured)) { phase.anchor(s.frame, s.t, period, periodMs > 0); anchored = true; }
      mt = Math.max(0, s.t - phase.startAtMs! - pausedMs);
      info.idx = Math.max(0, phase.index(s.frame) - pausedFrames);
    }
    info.frame = s.frame; info.t = s.t; info.dt = s.dt; info.mt = mt; info.paused = paused;

    if (s.t - lastReadout >= READOUT_MS) {
      lastReadout = s.t;
      const est = win.estimate();
      if (est.samples >= WARMUP_SAMPLES) {
        periodMs = est.periodMs;
        info.measuredHz = est.hz;
        info.mismatch = hzMismatch(est.hz, ctx.display.hz);
        if (s.t - lastHzUpdate >= LOG_MS || lastHzUpdate === -Infinity) {
          lastHzUpdate = s.t;
          if (Math.abs(est.hz - info.hz) > 0.005) { info.hz = est.hz; scene.hzChanged?.(est.hz, info, env); }
        }
      }
      refreshReadout();
    }
    if (s.t - lastLog >= LOG_MS) {
      lastLog = s.t;
      ctx.log(def.logEvent, scene.logData(info));
    }
    if (!paused) scene.frame(env, info);
  }

  return {
    async mount(el, context) {
      ctx = context;
      params = { ...context.params };
      dpr = context.display.dpr || 1;
      phase = new PhaseLock(context.startAtMs); pausedMs = 0; pausedFrames = 0; anchored = false; info.idx = undefined;
      paused = false; mt = 0; periodMs = 0; startT = Number.NaN; lines = []; warn = false;
      lastReadout = -Infinity; lastLog = -Infinity; lastHzUpdate = -Infinity;
      win = new IntervalWindow(480);
      info.hz = context.display.hz > 0 ? context.display.hz : 60;
      info.measuredHz = 0; info.mismatch = false; info.frame = 0; info.mt = 0;
      canvas = document.createElement('canvas');
      canvas.style.cssText = 'display:block;width:100vw;height:100vh;margin:0;padding:0;border:0';
      const c = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' } as CanvasRenderingContext2DSettings);
      if (!c) throw new Error('2D canvas context unavailable');
      g2d = c;
      el.appendChild(canvas);
      if (def.badgeUrl) badge = await loadImage(def.badgeUrl);
      if (!ctx) return; // unmounted while loading
      scene = def.create();
      onResize = () => {
        if (!ctx) return;
        ctx.display.width = window.innerWidth || ctx.display.width;
        ctx.display.height = window.innerHeight || ctx.display.height;
        dpr = window.devicePixelRatio || dpr;
        doLayout();
      };
      window.addEventListener('resize', onResize);
      doLayout();
      clock = startFrameClock(onFrame);
    },
    displayChanged() {
      if (!ctx) return;
      win = new IntervalWindow(480);
      periodMs = 0;
      info.measuredHz = 0;
      info.mismatch = false;
      info.hz = ctx.display.hz > 0 ? ctx.display.hz : 60;
      doLayout();
    },
    update(p) { setParams(p); },
    key(e) {
      if (!scene || e.ctrlKey || e.metaKey || e.altKey) return false;
      if (scene.key?.(e, api)) return true;
      if (e.key === ' ' || e.key === 'Spacebar') { api.togglePause(); return true; }
      return false;
    },
    gesture(g) {
      if (!scene) return false;
      if (scene.gesture?.(g, api)) return true;
      if (g === 'tap') { api.togglePause(); return true; }
      return false;
    },
    unmount() {
      clock?.stop(); clock = null;
      if (onResize) window.removeEventListener('resize', onResize);
      onResize = null;
      canvas?.remove();
      canvas = null; g2d = null; ctx = null; scene = null; badge = null;
    },
  };
}
