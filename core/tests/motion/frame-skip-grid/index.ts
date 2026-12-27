// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { startFrameClock, type FrameClock, type FrameSample } from '../../../runner/frameclock';
import { HzMeter, fmtHz, hzMismatch } from '../_timing/hzmeter';
import { PhaseLock } from '../_timing/phase';
import { keyStep, stepInList, swipeStep } from '../_timing/input';
import { createStage, fitFont, font, type Stage } from '../_timing/stage';
import {
  GRID_SIZES, MarkerSet, cellX, cellY, counterText, gridLayout, handAngle, litCell, resolveCells,
  type GridLayout,
} from './grid';

const BG = '#000000';
const LIT = '#ffffff';
const DARK = '#202020'; // grey 32
const MARK = '#ff2020';
const TEXT_MS = 250;

export function createFrameSkipGrid(): TestModule {
  let ctx: TestContext | null = null;
  let stage: Stage | null = null;
  let clock: FrameClock | null = null;
  let meter = new HzMeter(600);
  let cells = 60;
  let autoMode = true;
  let autoLocked = false;
  let lay: GridLayout | null = null;
  let markers = new MarkerSet(60);
  let lit = 0;
  let t0 = -1;
  let phase = new PhaseLock(undefined);
  let anchoredMeasured = false;
  let anchoredFirst = false;
  let lastT = 0;
  let lastFrame = 0;
  let lastText = -Infinity;
  let dropEvents = 0;
  let dropSkipped = 0;
  // Geometry cached at layout time.
  let cnt = { x: 0, y: 0, w: 0, h: 0, base: 0, font: '' };
  let dial = { cx: 0, cy: 0, r: 0, lw: 1 };
  let info = { x: 0, y: [0, 0, 0, 0], w: 0, h: 0, font: '', px: 0 };
  let area = { l: 0, t: 0, w: 0, h: 0 };

  /** Shared frame index: the local rAF count, or the count since ctx.startAtMs when phase-locked. */
  const idxOf = (frame: number): number => (phase.active ? phase.index(frame) : frame);
  const reportedHz = (): number => ctx?.display.hz ?? 0;

  function drawCell(i: number, t: number): void {
    if (!stage || !lay || i < 0 || i >= cells) return;
    const { g } = stage;
    const x = cellX(lay, i);
    const y = cellY(lay, i);
    g.fillStyle = i === lit ? LIT : DARK;
    g.fillRect(x, y, lay.size, lay.size);
    if (markers.isMarked(i, t)) {
      const mh = Math.max(2, Math.round(lay.size * 0.3));
      g.fillStyle = MARK;
      g.fillRect(x, y + lay.size - mh, lay.size, mh);
    }
  }

  function repaintGrid(t: number): void {
    if (!stage) return;
    stage.g.fillStyle = BG;
    stage.g.fillRect(area.l, area.t, area.w, area.h);
    lay = gridLayout(cells, area.w, area.h, area.l, area.t);
    for (let i = 0; i < cells; i++) drawCell(i, t);
  }

  function layout(s: Stage): void {
    stage = s;
    const { g, w, h } = s;
    g.fillStyle = BG;
    g.fillRect(0, 0, w, h);
    const px = h * 0.26;
    cnt = {
      x: Math.round(w * 0.03), y: Math.round(h * 0.02), w: Math.round(px * 0.62 * 3) + 24, h: Math.round(px * 1.05),
      base: Math.round(h * 0.28), font: font(px),
    };
    const r = Math.round(Math.min(h * 0.15, w * 0.1));
    dial = { cx: Math.round(w * 0.86), cy: Math.round(h * 0.18), r, lw: Math.max(2, Math.round(s.dpr * 3)) };
    const ip = h * 0.034;
    info = {
      x: Math.round(w * 0.36), y: [0.08, 0.14, 0.2, 0.26].map((v) => Math.round(h * v)),
      w: Math.round(w * 0.4), h: Math.round(h * 0.3), font: font(ip, false), px: ip,
    };
    area = { l: Math.round(w * 0.03), t: Math.round(h * 0.38), w: Math.round(w * 0.94), h: Math.round(h * 0.59) };
    // Static dial: ring and 60 ticks.
    g.strokeStyle = '#808080';
    g.lineWidth = Math.max(1, Math.round(s.dpr));
    g.beginPath();
    g.arc(dial.cx, dial.cy, dial.r, 0, Math.PI * 2);
    g.stroke();
    for (let k = 0; k < 60; k++) {
      const a = (k / 60) * Math.PI * 2;
      const len = k % 5 === 0 ? 0.16 : 0.08;
      g.beginPath();
      g.moveTo(Math.round(dial.cx + Math.sin(a) * dial.r), Math.round(dial.cy - Math.cos(a) * dial.r));
      g.lineTo(Math.round(dial.cx + Math.sin(a) * dial.r * (1 - len)), Math.round(dial.cy - Math.cos(a) * dial.r * (1 - len)));
      g.stroke();
    }
    repaintGrid(lastT);
    lastText = -Infinity;
  }

  function drawCounter(frame: number): void {
    if (!stage) return;
    const { g } = stage;
    g.fillStyle = BG;
    g.fillRect(cnt.x, cnt.y, cnt.w, cnt.h);
    g.font = cnt.font;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillStyle = LIT;
    g.fillText(counterText(frame), cnt.x, cnt.base);
  }

  function drawDial(t: number): void {
    if (!stage) return;
    const { g } = stage;
    const inner = Math.round(dial.r * 0.8);
    g.fillStyle = BG;
    g.fillRect(dial.cx - inner, dial.cy - inner, inner * 2 + 1, inner * 2 + 1);
    const a = handAngle(t, t0 < 0 ? t : t0);
    g.strokeStyle = LIT;
    g.lineWidth = dial.lw;
    g.beginPath();
    g.moveTo(dial.cx, dial.cy);
    g.lineTo(Math.round(dial.cx + Math.sin(a) * inner), Math.round(dial.cy - Math.cos(a) * inner));
    g.stroke();
  }

  function drawInfo(est: { hz: number }): void {
    if (!stage) return;
    const { g } = stage;
    g.fillStyle = BG;
    g.fillRect(info.x, info.y[0] - Math.round(stage.h * 0.04), info.w, info.h);
    g.textAlign = 'left';
    const warn = hzMismatch(est.hz, reportedHz());
    const line = (i: number, text: string, color: string): void => {
      g.font = fitFont(text, info.w - 8, info.px, false);
      g.fillStyle = color;
      g.fillText(text, info.x, info.y[i]);
    };
    line(0, `${cells} cells (${autoMode ? 'auto' : 'fixed'}), one per refresh`, '#e8e8e8');
    line(1, `measured ${fmtHz(est.hz)} Hz  reported ${reportedHz() > 0 ? reportedHz().toFixed(2) : 'n/a'}`, warn ? '#f1c40f' : '#e8e8e8');
    line(2, `drops: ${dropEvents} events, ${dropSkipped} skipped`, dropEvents > 0 ? '#ff5050' : '#e8e8e8');
    line(3, meter.warming ? 'warming up... (drops not counted)' : warn ? 'WARNING: measured differs >1% from reported' : 'red bar = drop here (1 s)', '#8a8a8a');
  }

  function setCells(n: number, why: string): void {
    cells = n;
    markers = new MarkerSet(n);
    lit = litCell(idxOf(lastFrame), n);
    repaintGrid(lastT);
    ctx?.log('grid', { cells: n, why });
  }

  function resetCounts(): void {
    meter.reset(lastFrame);
    markers.clear();
    dropEvents = 0; dropSkipped = 0;
    repaintGrid(lastT);
    lastText = -Infinity;
  }

  function onFrame(s: FrameSample): void {
    if (!ctx || !stage) return;
    if (t0 < 0) t0 = phase.active ? phase.startAtMs! : s.t;
    lastT = s.t; lastFrame = s.frame;
    if (phase.active && !anchoredFirst) { anchoredFirst = true; phase.anchor(s.frame, s.t, reportedHz() > 0 ? 1000 / reportedHz() : 1000 / 60, false); }
    if (phase.active && !anchoredMeasured && meter.samples >= 120) {
      const est0 = meter.live();
      if (est0.periodMs > 0) { anchoredMeasured = true; phase.anchor(s.frame, s.t, est0.periodMs, true); ctx.log('phase', { offset: phase.offset, idx: phase.index(s.frame) }); }
    }
    const miss = meter.push(s.frame, s.dt, s.t);
    const prev = lit;
    lit = litCell(idxOf(s.frame), cells);
    if (miss) {
      ctx.log('missed', { frame: miss.frame, dt: miss.dt, skipped: miss.skipped });
      dropEvents++; dropSkipped += miss.skipped;
      markers.mark(lit, s.t);
    }
    if (prev !== lit) drawCell(prev, s.t);
    drawCell(lit, s.t);
    if (markers.active > 0) markers.expire(s.t, (c) => drawCell(c, s.t));
    drawCounter(idxOf(s.frame));
    drawDial(s.t);
    if (s.t - lastText >= TEXT_MS) {
      lastText = s.t;
      const est = meter.live();
      if (autoMode && !autoLocked && meter.samples >= 120 && est.hz > 0) {
        autoLocked = true;
        const n = resolveCells('auto', est.hz, reportedHz());
        if (n !== cells) setCells(n, 'auto-measured');
      }
      drawInfo(est);
      ctx.hud(`${cells} cells  ${fmtHz(est.hz)} Hz  drops ${dropEvents}`);
    }
  }

  function applyParams(params: Record<string, unknown>): void {
    const p = params.cells;
    autoMode = !(typeof p === 'string' || typeof p === 'number') || p === 'auto' || !(Number(p) >= 2);
    autoLocked = false;
    const est = meter.samples >= 120 ? meter.live().hz : 0;
    const n = resolveCells(autoMode ? 'auto' : p, est, reportedHz());
    if (n !== cells || stage) setCells(n, 'param');
  }

  function stepCells(d: 1 | -1): boolean {
    autoMode = false;
    setCells(stepInList(GRID_SIZES, cells, d), 'step');
    return true;
  }

  return {
    mount(el, context) {
      ctx = context;
      meter = new HzMeter(600);
      phase = new PhaseLock(context.startAtMs); anchoredFirst = false; anchoredMeasured = false;
      t0 = -1; lastT = 0; lastFrame = 0; lit = 0; dropEvents = 0; dropSkipped = 0; autoLocked = false;
      const p = context.params.cells;
      autoMode = !(typeof p === 'string' || typeof p === 'number') || p === 'auto' || !(Number(p) >= 2);
      cells = resolveCells(autoMode ? 'auto' : p, 0, context.display.hz);
      markers = new MarkerSet(cells);
      stage = createStage(el, context, layout);
      clock = startFrameClock(onFrame);
    },
    displayChanged() {
      if (!stage) return;
      resetCounts();
      autoLocked = false;
      anchoredMeasured = false;
      if (autoMode) setCells(resolveCells('auto', 0, reportedHz()), 'display-changed');
    },
    update(params) { if (stage) applyParams(params); },
    key(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (e.key === 'r' || e.key === 'R') { resetCounts(); return true; }
      const d = keyStep(e.key);
      return d !== 0 ? stepCells(d) : false;
    },
    gesture(g) {
      if (g === 'tap') { resetCounts(); return true; }
      const d = swipeStep(g);
      return d !== 0 ? stepCells(d) : false;
    },
    unmount() {
      clock?.stop(); clock = null;
      stage?.destroy(); stage = null; lay = null; ctx = null;
    },
  };
}

export default createFrameSkipGrid();
