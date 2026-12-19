// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { startFrameClock, type FrameClock, type FrameSample } from '../../../runner/frameclock';
import { HzMeter, fmtHz, hzMismatch } from '../_timing/hzmeter';
import { keyStep, swipeStep } from '../_timing/input';
import { createStage, fitFont, font, wrapLines, type Stage } from '../_timing/stage';
import { FrameGate, RateCounter, shipX, sweepAt, sweepSteps } from './schedule';

const BG = '#000000';
const TEXT_MS = 250;
const LOCK_SAMPLES = 120;
const MAX_DT = 250; // a longer gap is a stall: do not advance the sweep clock

// GG ship: an original arrowhead with a twin-engine block (unit coordinates, nose at +x).
const SHIP: [number, number][] = [[1, 0], [-0.55, -0.8], [-0.25, -0.3], [-0.8, -0.3], [-0.8, 0.3], [-0.25, 0.3], [-0.55, 0.8]];

export function createVrrSweep(): TestModule {
  let ctx: TestContext | null = null;
  let stage: Stage | null = null;
  let clock: FrameClock | null = null;
  let meter = new HzMeter(600);
  const gate = new FrameGate();
  const counter = new RateCounter(1000);
  let steps = sweepSteps(60);
  let autoMax = true;
  let maxLocked = false;
  let holdMs = 2000;
  let speed = 960;
  let elapsed = 0;
  // Phase lock: with ctx.startAtMs the sweep position is (frame time - t0) + adj, where adj holds pauses and manual jumps.
  let adj = 0;
  let lastBase = 0;
  let paused = false;
  let curIdx = -1;
  let lastMeasured = 0;
  let lastText = -Infinity;
  let shipS = 40;
  let cy = 0;
  let oldX = Number.NaN;
  let pts: [number, number][] = [];
  let geo = { x: 0, lineY: [0, 0, 0], bigPx: 0, smallPx: 0, clearH: 0 };

  const reportedHz = (): number => ctx?.display.hz ?? 0;
  const periodMs = (): number => (meter.miss.period > 0 ? meter.miss.period : reportedHz() > 0 ? 1000 / reportedHz() : 1000 / 60);

  function layout(s: Stage): void {
    stage = s;
    const { g, w, h } = s;
    shipS = Math.max(8, Math.round(h * 0.06));
    cy = Math.round(h * 0.62);
    pts = SHIP.map(([x, y]) => [Math.round(x * shipS), Math.round(y * shipS)]);
    g.fillStyle = BG;
    g.fillRect(0, 0, w, h);
    // Static lane guides and a fixed 100 css px ruler under the lane.
    g.fillStyle = '#303030';
    g.fillRect(0, cy - Math.round(shipS * 1.15), w, Math.max(1, Math.round(s.dpr)));
    g.fillRect(0, cy + Math.round(shipS * 1.15), w, Math.max(1, Math.round(s.dpr)));
    g.fillStyle = '#606060';
    const tick = Math.max(1, Math.round(100 * s.dpr));
    for (let x = 0; x < w; x += tick) g.fillRect(x, cy + Math.round(shipS * 1.3), Math.max(1, Math.round(s.dpr)), Math.round(shipS * 0.3));
    geo = {
      x: Math.round(w * 0.04),
      lineY: [0.1, 0.19, 0.27].map((v) => Math.round(h * v)),
      bigPx: h * 0.07, smallPx: h * 0.032, clearH: Math.round(h * 0.32),
    };
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    const sp = h * 0.032;
    const maxChars = Math.max(10, Math.floor((w - 2 * geo.x) / (0.62 * sp)));
    const help = [
      'No browser API reports VRR state, so this is a visual check.',
      'On a VRR display the ship stays smooth at off-rates (100, 90, 72 fps). On a fixed-rate display it judders.',
      'Space / tap = pause or resume the sweep. Arrow keys / swipe = previous or next step.',
    ].flatMap((l) => wrapLines(l, maxChars));
    g.font = font(sp, false);
    g.fillStyle = '#8a8a8a';
    help.forEach((l, i) => g.fillText(l, geo.x, Math.round(h * 0.8 + i * sp * 1.35)));
    oldX = Number.NaN;
    lastText = -Infinity;
  }

  function drawShip(t: number): void {
    if (!stage) return;
    const { g, w } = stage;
    const ext = Math.round(shipS * 0.8) + 2;
    if (!Number.isNaN(oldX)) {
      g.fillStyle = BG;
      g.fillRect(oldX - ext, cy - ext, shipS + ext + 3, ext * 2 + 1);
    }
    const x = shipX(t, speed, w, shipS * 2);
    g.fillStyle = '#ffcc33';
    g.beginPath();
    g.moveTo(x + pts[0][0], cy + pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(x + pts[i][0], cy + pts[i][1]);
    g.closePath();
    g.fill();
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(x + Math.round(shipS * 0.2), cy, Math.max(2, Math.round(shipS * 0.18)), 0, Math.PI * 2);
    g.fill();
    oldX = x;
  }

  function drawInfo(measuredHz: number, pos: ReturnType<typeof sweepAt>): void {
    if (!stage) return;
    const { g, w } = stage;
    g.fillStyle = BG;
    g.fillRect(0, 0, w, geo.clearH);
    g.textAlign = 'left';
    const maxW = w - 2 * geo.x;
    const line = (i: number, text: string, color: string, px: number, bold: boolean): void => {
      g.font = fitFont(text, maxW, px, bold);
      g.fillStyle = color;
      g.fillText(text, geo.x, geo.lineY[i]);
    };
    line(0, `TARGET ${pos.target} fps`, '#ffffff', geo.bigPx, true);
    line(1, meter.warming
      ? 'warming up... (first second ignored)'
      : `Measured content rate: ${lastMeasured > 0 ? lastMeasured.toFixed(1) : '--'} fps    step ${pos.index + 1}/${steps.length}, ${(pos.stepRemainingMs / 1000).toFixed(1)} s left${paused ? '   PAUSED' : ''}`,
    '#2ecc71', geo.smallPx, false);
    const warn = hzMismatch(measuredHz, reportedHz());
    line(2, `Display: ${fmtHz(measuredHz)} Hz measured, ${reportedHz() > 0 ? reportedHz().toFixed(2) : 'n/a'} Hz reported${warn ? '   WARNING: differs >1%' : ''}`,
      warn ? '#f1c40f' : '#8a8a8a', geo.smallPx, false);
  }

  function rebuildSteps(maxHz: number): void {
    steps = sweepSteps(maxHz);
    if (ctx?.startAtMs === undefined) elapsed = 0; // synced: keep the shared position so devices stay in step
    curIdx = -1;
  }

  function readParams(p: Record<string, unknown>): void {
    const hold = Number(p.holdSec);
    holdMs = Number.isFinite(hold) && hold >= 0.5 ? Math.min(10, hold) * 1000 : 2000;
    const sp = Number(p.speed);
    speed = Number.isFinite(sp) && sp > 0 ? Math.min(3840, sp) : 960;
    const mx = Number(p.maxHz);
    autoMax = !(Number.isFinite(mx) && mx >= 24);
    if (!autoMax) rebuildSteps(mx);
  }

  function onFrame(s: FrameSample): void {
    if (!ctx || !stage) return;
    meter.push(s.frame, s.dt, s.t);
    if (ctx.startAtMs !== undefined) {
      lastBase = Math.max(0, s.t - ctx.startAtMs);
      if (paused) adj = elapsed - lastBase; else elapsed = Math.max(0, lastBase + adj);
    } else if (!paused && s.dt > 0 && s.dt < MAX_DT) elapsed += s.dt;
    const pos = sweepAt(elapsed, steps, holdMs);
    if (pos.index !== curIdx) {
      if (curIdx >= 0) ctx.log('vrr', { target: steps[curIdx], measured: lastMeasured, displayHz: meter.live().hz, step: curIdx });
      curIdx = pos.index;
      gate.reset();
      counter.reset();
      lastMeasured = 0;
    }
    if (gate.accept(s.t, pos.target, periodMs())) {
      counter.add(s.t);
      drawShip(ctx.startAtMs !== undefined ? s.t - ctx.startAtMs : s.t);
    }
    if (s.t - lastText >= TEXT_MS) {
      lastText = s.t;
      lastMeasured = counter.rate(s.t);
      const est = meter.live();
      if (autoMax && !maxLocked && meter.samples >= LOCK_SAMPLES && est.hz > 0) {
        maxLocked = true;
        const m = Math.round(est.hz);
        if (m !== steps[steps.length - 1]) rebuildSteps(m);
      }
      drawInfo(est.hz, pos);
      ctx.hud(`target ${pos.target} fps, measured ${lastMeasured > 0 ? lastMeasured.toFixed(1) : '--'} fps`);
    }
  }

  function jump(d: 1 | -1): boolean {
    const n = steps.length;
    const cur = sweepAt(elapsed, steps, holdMs).index;
    elapsed = ((cur + d + n) % n) * holdMs;
    adj = elapsed - lastBase;
    lastText = -Infinity;
    return true;
  }
  function togglePause(): boolean { paused = !paused; lastText = -Infinity; return true; }

  return {
    mount(el, context) {
      ctx = context;
      meter = new HzMeter(600);
      gate.reset(); counter.reset();
      elapsed = 0; adj = 0; lastBase = 0; curIdx = -1; paused = false; maxLocked = false; lastMeasured = 0;
      steps = sweepSteps(context.display.hz > 0 ? context.display.hz : 60);
      readParams(context.params);
      stage = createStage(el, context, layout);
      clock = startFrameClock(onFrame);
    },
    update(params) { readParams(params); lastText = -Infinity; },
    key(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (e.key === ' ' || e.key === 'Spacebar') return togglePause();
      const d = keyStep(e.key);
      return d !== 0 ? jump(d) : false;
    },
    gesture(g) {
      if (g === 'tap') return togglePause();
      const d = swipeStep(g);
      return d !== 0 ? jump(d) : false;
    },
    unmount() {
      clock?.stop(); clock = null;
      stage?.destroy(); stage = null; ctx = null;
    },
  };
}

export default createVrrSweep();
