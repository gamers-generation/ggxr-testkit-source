// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { startFrameClock, type FrameClock, type FrameSample } from '../../../runner/frameclock';
import { HzMeter, fmtHz, hzMismatch } from '../_timing/hzmeter';
import { keyStep, stepInList, swipeStep } from '../_timing/input';
import { createStage, fitFont, font, type Stage } from '../_timing/stage';
import {
  FPS_OPTIONS, RunTracker, cadencePattern, contentIndex, observedText, panOffset, parseFps, stepPx, tileStripes,
} from './cadence';

const BG = '#000000';
const TEXT_MS = 250;
const LOCK_SAMPLES = 120;

export function createCadence(): TestModule {
  let ctx: TestContext | null = null;
  let stage: Stage | null = null;
  let clock: FrameClock | null = null;
  let meter = new HzMeter(600);
  const tracker = new RunTracker();
  let fps = 24;
  let speed = 480;
  let t0 = -1;
  let periodMs = 1000 / 60;
  let lockedHz = 0;
  let drawnIdx = -1;
  let lastText = -Infinity;
  let lastIdx = 0;
  let step = 1;
  let tileW = 512;
  let stripes: number[] = [];
  let geo = { py: 0, ph: 0, barsH: 0, shapeY: 0, shapeR: 0, infoH: 0, infoPx: 0, bigPx: 0, lineY: [0, 0, 0, 0], x: 0 };

  const reportedHz = (): number => ctx?.display.hz ?? 0;
  const hzForPattern = (): number => (lockedHz > 0 ? lockedHz : reportedHz());

  function layout(s: Stage): void {
    stage = s;
    const { w, h } = s;
    tileW = Math.max(16, Math.round(512 * s.dpr));
    stripes = tileStripes(tileW, s.dpr);
    step = stepPx(speed, fps, s.dpr);
    const py = Math.round(h * 0.2);
    const ph = h - py;
    geo = {
      py, ph, barsH: Math.round(ph * 0.45), shapeY: py + Math.round(ph * 0.75), shapeR: Math.round(ph * 0.14),
      infoH: py, infoPx: h * 0.034, bigPx: h * 0.045,
      lineY: [0.045, 0.09, 0.135, 0.18].map((v) => Math.round(h * v)), x: Math.round(w * 0.03),
    };
    s.g.fillStyle = BG;
    s.g.fillRect(0, 0, w, h);
    drawnIdx = -1;
    lastText = -Infinity;
    drawPattern(panOffset(lastIdx, step, tileW));
  }

  function drawPattern(off: number): void {
    if (!stage) return;
    const { g, w } = stage;
    g.fillStyle = BG;
    g.fillRect(0, geo.py, w, geo.ph);
    g.fillStyle = '#ffffff';
    for (let base = -off; base < w; base += tileW) {
      for (let i = 0; i < stripes.length; i += 2) {
        const x0 = base + stripes[i];
        const x1 = base + stripes[i + 1];
        if (x1 <= 0 || x0 >= w) continue;
        g.fillRect(x0, geo.py, x1 - x0, geo.barsH);
      }
    }
    // GG-neutral shapes: square, circle, diamond, triangle (grey, no badge).
    g.fillStyle = '#d8d8d8';
    const r = geo.shapeR;
    for (let base = -off; base < w + tileW; base += tileW) {
      for (let k = 0; k < 4; k++) {
        const cx = base + Math.round(tileW * (0.125 + 0.25 * k));
        if (cx + r < 0 || cx - r > w) continue;
        const cy = geo.shapeY;
        if (k === 0) g.fillRect(cx - r, cy - r, r * 2, r * 2);
        else {
          g.beginPath();
          if (k === 1) g.arc(cx, cy, r, 0, Math.PI * 2);
          else if (k === 2) { g.moveTo(cx, cy - r); g.lineTo(cx + r, cy); g.lineTo(cx, cy + r); g.lineTo(cx - r, cy); g.closePath(); }
          else { g.moveTo(cx, cy - r); g.lineTo(cx + r, cy + r); g.lineTo(cx - r, cy + r); g.closePath(); }
          g.fill();
        }
      }
    }
    // Fixed fixation mark between the bars and the shapes (does not move).
    g.fillStyle = '#ff3b30';
    const mw = Math.max(4, Math.round(stage.dpr * 6));
    g.fillRect((w >> 1) - (mw >> 1), geo.py + geo.barsH, mw, Math.round(geo.ph * 0.08));
  }

  function drawInfo(est: { hz: number }): void {
    if (!stage) return;
    const { g, w } = stage;
    const pat = cadencePattern(hzForPattern(), fps);
    g.fillStyle = BG;
    g.fillRect(0, 0, w, geo.infoH);
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    const maxW = w - 2 * geo.x;
    const line = (i: number, text: string, color: string, big = false): void => {
      g.font = fitFont(text, maxW, big ? geo.bigPx : geo.infoPx, big);
      g.fillStyle = color;
      g.fillText(text, geo.x, geo.lineY[i]);
    };
    const warn = hzMismatch(est.hz, reportedHz());
    line(0, `Content ${fps.toFixed(3).replace(/\.?0+$/, '')} fps on ${fmtHz(hzForPattern())} Hz${lockedHz > 0 ? ' (measured)' : ' (reported)'}${warn ? '  WARNING: differs >1% from reported' : ''}`, warn ? '#f1c40f' : '#8a8a8a');
    line(1, `Expected cadence ${pat.text}`, pat.exact ? '#ffffff' : '#f1c40f', true);
    line(2, meter.warming ? 'Observed on screen: warming up...' : `Observed on screen: ${observedText(tracker.recent(8))}`, '#2ecc71');
    line(3, `Pan ${speed} px/s = ${step} device px per content frame   (arrows / swipe: 23.976 / 24 / 25 fps)`, '#8a8a8a');
  }

  function logCadence(why: string): void {
    if (!ctx) return;
    const hz = hzForPattern();
    const pat = cadencePattern(hz, fps);
    ctx.log('cadence', { pattern: pat.text, hz, fps, observed: observedText(tracker.recent(8)), why });
  }

  function onFrame(s: FrameSample): void {
    if (!ctx || !stage) return;
    if (t0 < 0) t0 = ctx.startAtMs ?? s.t; // shared t=0 when synced: content index depends only on (t - t0)
    meter.push(s.frame, s.dt, s.t);
    if (meter.warming) tracker.reset();
    const idx = contentIndex(s.t, t0, fps, periodMs);
    lastIdx = idx;
    tracker.feed(idx);
    if (idx !== drawnIdx) {
      drawnIdx = idx;
      drawPattern(panOffset(idx, step, tileW));
    }
    if (s.t - lastText >= TEXT_MS) {
      lastText = s.t;
      const est = meter.live();
      if (lockedHz === 0 && meter.samples >= LOCK_SAMPLES && est.hz > 0) {
        lockedHz = est.hz;
        periodMs = est.meanMs;
        logCadence('locked');
      }
      drawInfo(est);
      ctx.hud(`${fps.toFixed(3)} fps on ${fmtHz(hzForPattern())} Hz: ${cadencePattern(hzForPattern(), fps).text}`);
    }
  }

  function setFps(v: number, why: string): void {
    fps = v;
    step = stage ? stepPx(speed, fps, stage.dpr) : 1;
    tracker.reset();
    t0 = -1;
    drawnIdx = -1;
    lastText = -Infinity;
    logCadence(why);
  }

  function readParams(p: Record<string, unknown>): void {
    fps = parseFps(p.fps ?? 24);
    const sp = Number(p.speed);
    speed = Number.isFinite(sp) && sp > 0 ? Math.min(3840, sp) : 480;
  }

  function stepFps(d: 1 | -1): boolean {
    const i = FPS_OPTIONS.findIndex((f) => Math.abs(f - fps) < 1e-6);
    const next = stepInList(FPS_OPTIONS as unknown as number[], i < 0 ? 24 : FPS_OPTIONS[i], d);
    setFps(next, 'step');
    return true;
  }

  return {
    mount(el, context) {
      ctx = context;
      meter = new HzMeter(600);
      tracker.reset();
      readParams(context.params);
      t0 = -1; lockedHz = 0; periodMs = context.display.hz > 0 ? 1000 / context.display.hz : 1000 / 60;
      drawnIdx = -1; lastIdx = 0;
      stage = createStage(el, context, layout);
      clock = startFrameClock(onFrame);
    },
    displayChanged() { tracker.reset(); lockedHz = 0; periodMs = reportedHz() > 0 ? 1000 / reportedHz() : 1000 / 60; },
    update(params) {
      const prevFps = fps;
      readParams(params);
      if (stage) step = stepPx(speed, fps, stage.dpr);
      if (fps !== prevFps) setFps(fps, 'param');
      lastText = -Infinity;
    },
    key(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (e.key === 'r' || e.key === 'R') { tracker.reset(); return true; }
      const d = keyStep(e.key);
      return d !== 0 ? stepFps(d) : false;
    },
    gesture(g) {
      if (g === 'tap') { tracker.reset(); return true; }
      const d = swipeStep(g);
      return d !== 0 ? stepFps(d) : false;
    },
    unmount() {
      clock?.stop(); clock = null;
      stage?.destroy(); stage = null; ctx = null;
    },
  };
}

export default createCadence();
