// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { startFrameClock, type FrameClock, type FrameSample, type HzEstimate } from '../../../runner/frameclock';
import { HzMeter } from '../_timing/hzmeter';
import { keyStep, swipeStep, wrap } from '../_timing/input';
import { createStage, fitFont, font, wrapLines, type Stage } from '../_timing/stage';
import { VIEWS, IntervalRing, barClass, barFraction, formatReadout, type MeterView } from './meter';

const BG = '#000000';
const FG = '#e8e8e8';
const DIM = '#8a8a8a';
const GOOD = '#2ecc71';
const WARN = '#f1c40f';
const BAD = '#ff3b30';
const BAR_COLOR = [GOOD, WARN, BAD] as const;
const TEXT_MS = 100;
const LOG_MS = 1000;

interface Geo {
  bigRight: number; bigY: number; bigFont: string;
  rowsX: number; rowsRight: number; rowY: number[]; rowH: number; rowFont: string;
  warnY: number; warnPx: number; warnW: number; hzSuffixX: number; valueW: number;
  gx: number; gy: number; gw: number; gh: number; barW: number; bars: number;
}

export function createRefreshMeter(): TestModule {
  let ctx: TestContext | null = null;
  let stage: Stage | null = null;
  let clock: FrameClock | null = null;
  let meter = new HzMeter(600);
  let ring = new IntervalRing(1);
  let geo: Geo | null = null;
  let view: MeterView = 'live';
  let lastText = -Infinity;
  let lastLog = -Infinity;
  let live: HzEstimate | null = null;
  let cum: HzEstimate | null = null;

  const reportedHz = (): number => ctx?.display.hz ?? 0;
  const edidHz = (): number | null => ctx?.display.identity?.nativeMode?.hz ?? null;

  function layout(s: Stage): void {
    stage = s;
    const { g, w, h } = s;
    const bigPx = Math.min(h * 0.2, w * 0.09);
    const rowsRightX = Math.round(w * 0.5);
    const rowsLeftX = Math.round(w * 0.06);
    // Budget: longest label (20 chars) + value (10 chars) + 2 gap must fit between the row edges.
    const rowPx = Math.max(10, Math.min(h * 0.038, (rowsRightX - rowsLeftX) / (32 * 0.62)));
    const rowH = Math.round(h * 0.06);
    const rowY: number[] = [];
    for (let i = 0; i < 7; i++) rowY.push(Math.round(h * 0.45 + i * rowH));
    const barW = Math.max(2, Math.round(s.dpr * 2));
    const gx = Math.round(w * 0.58);
    const gw = Math.round(w * 0.38);
    geo = {
      bigRight: Math.round(w * 0.56), bigY: Math.round(h * 0.3), bigFont: font(bigPx),
      hzSuffixX: Math.round(w * 0.575),
      rowsX: rowsLeftX, rowsRight: rowsRightX, rowY, rowH, rowFont: font(rowPx, false),
      warnY: Math.round(h * 0.9), warnPx: rowPx, warnW: w - 2 * rowsLeftX,
      valueW: Math.round(10.5 * 0.62 * rowPx),
      gx, gy: Math.round(h * 0.47), gw, gh: Math.round(h * 0.3), barW, bars: Math.max(1, Math.floor(gw / barW)),
    };
    if (ring.size !== geo.bars) ring = new IntervalRing(geo.bars);
    // Static layer: drawn once per layout.
    g.fillStyle = BG;
    g.fillRect(0, 0, w, h);
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    g.fillStyle = DIM;
    g.font = font(rowPx);
    g.fillText('REFRESH METER', geo.rowsX, Math.round(h * 0.09));
    const hint = 'R = reset   |   swipe = live / cumulative   |   first 1 s discarded';
    g.font = fitFont(hint, w - 2 * geo.rowsX, rowPx * 0.8, false);
    g.fillText(hint, geo.rowsX, Math.round(h * 0.14));
    g.font = font(bigPx * 0.4);
    g.fillStyle = FG;
    g.fillText('Hz', geo.hzSuffixX, geo.bigY);
    g.font = geo.rowFont;
    g.fillStyle = DIM;
    const labels = ['Frame period', 'Jitter (sigma)', 'Missed frames', 'Intervals used', 'Reported by OS', 'EDID native', 'Measured vs reported'];
    labels.forEach((l, i) => g.fillText(l, geo!.rowsX, rowY[i]));
    const capPx = rowPx * 0.8;
    const capLines = wrapLines('Frame intervals, newest at right. Mid line = median, top = 2x median. Red = missed frame.',
      Math.floor((w - gx - Math.round(w * 0.02)) / (0.62 * capPx)));
    g.font = font(capPx, false);
    capLines.forEach((l, i) => g.fillText(l, gx, geo!.gy - Math.round(h * 0.02) - Math.round((capLines.length - 1 - i) * capPx * 1.3)));
    lastText = -Infinity; // force a value refresh
    refreshValues(0);
  }

  function refreshValues(t: number): void {
    if (!stage || !geo || !ctx) return;
    const { g, w } = stage;
    lastText = t;
    live = meter.live();
    const est = view === 'cumulative' ? (cum ?? meter.cumulative()) : live;
    if (view === 'cumulative' && !cum) cum = est;
    const r = formatReadout({
      hz: est.hz, periodMs: est.periodMs, jitterMs: est.jitterMs, samples: est.samples,
      missed: meter.miss.total, reportedHz: reportedHz(), edidHz: edidHz(),
    });
    // Big number
    g.fillStyle = BG;
    g.fillRect(0, geo.bigY - Math.round(stage.h * 0.2), geo.bigRight + 2, Math.round(stage.h * 0.24));
    g.font = geo.bigFont;
    g.textAlign = 'right';
    g.fillStyle = r.warning ? WARN : FG;
    g.fillText(r.hz, geo.bigRight, geo.bigY);
    // Rows
    const vals = [r.period, r.jitter, r.missed, r.samples, r.reported, r.edid, r.diff];
    g.font = geo.rowFont;
    for (let i = 0; i < vals.length; i++) {
      g.fillStyle = BG;
      g.fillRect(geo.rowsRight - geo.valueW, geo.rowY[i] - geo.rowH + 6, geo.valueW + 4, geo.rowH);
      g.fillStyle = i === 2 && meter.miss.total > 0 ? BAD : FG;
      g.fillText(vals[i], geo.rowsRight, geo.rowY[i]);
    }
    // View tag + warning line
    g.textAlign = 'left';
    g.fillStyle = BG;
    g.fillRect(geo.rowsX, geo.warnY - geo.rowH, w - geo.rowsX, geo.rowH + 8);
    const msg = r.warning || (meter.warming ? 'warming up...' : `view: ${view}${view === 'cumulative' ? ' (last 30000 intervals)' : ' (last 600 intervals)'}`);
    g.font = fitFont(msg, geo.warnW, geo.warnPx);
    g.fillStyle = r.warning ? WARN : DIM;
    g.fillText(msg, geo.rowsX, geo.warnY);
  }

  function drawGraph(): void {
    if (!stage || !geo) return;
    const { g } = stage;
    const per = live && live.periodMs > 0 ? live.periodMs : reportedHz() > 0 ? 1000 / reportedHz() : 16.667;
    g.fillStyle = BG;
    g.fillRect(geo.gx, geo.gy, geo.gw, geo.gh + 2);
    g.fillStyle = '#333333';
    g.fillRect(geo.gx, geo.gy + (geo.gh >> 1), geo.gw, 1);
    g.fillRect(geo.gx, geo.gy + geo.gh, geo.gw, 1);
    const n = ring.length;
    const bw = Math.max(1, geo.barW - 1);
    let cls = -1;
    for (let i = 0; i < n; i++) {
      const dt = ring.at(i);
      const c = barClass(dt, per);
      if (c !== cls) { g.fillStyle = BAR_COLOR[c]; cls = c; }
      const bh = Math.max(1, Math.round(barFraction(dt, per) * geo.gh));
      g.fillRect(geo.gx + (geo.bars - n + i) * geo.barW, geo.gy + geo.gh - bh, bw, bh);
    }
  }

  function doReset(frame: number): void {
    meter.reset(frame);
    ring.clear();
    live = null; cum = null;
    lastLog = -Infinity;
    refreshValues(0);
  }

  let lastFrame = 0;
  function onFrame(s: FrameSample): void {
    if (!ctx) return;
    lastFrame = s.frame;
    const miss = meter.push(s.frame, s.dt, s.t);
    if (!meter.warming && s.dt > 0) ring.push(s.dt);
    if (miss) ctx.log('missed', { frame: miss.frame, dt: miss.dt, skipped: miss.skipped });
    if (s.t - lastText >= TEXT_MS) refreshValues(s.t);
    drawGraph();
    if (s.t - lastLog >= LOG_MS) {
      if (lastLog !== -Infinity) {
        cum = meter.cumulative();
        if (cum.hz > 0) {
          ctx.log('hz', {
            hz: cum.hz, periodMs: cum.periodMs, jitterMs: cum.jitterMs, missed: meter.miss.total,
            samples: cum.samples, reportedHz: reportedHz(), edidHz: edidHz(),
          });
          ctx.hud(`${cum.hz.toFixed(2)} Hz  ${cum.periodMs.toFixed(3)} ms  jitter ${cum.jitterMs.toFixed(3)} ms  missed ${meter.miss.total}`);
        }
      }
      lastLog = s.t;
    }
  }

  function setView(d: 1 | -1): boolean {
    view = VIEWS[wrap(VIEWS.indexOf(view) + d, VIEWS.length)];
    if (view === 'cumulative') cum = meter.cumulative();
    refreshValues(0);
    return true;
  }

  return {
    mount(el, context) {
      ctx = context;
      meter = new HzMeter(600);
      view = 'live';
      live = null; cum = null; lastLog = -Infinity;
      stage = createStage(el, context, layout);
      clock = startFrameClock(onFrame);
    },
    displayChanged() { doReset(lastFrame); },
    update() { /* no params */ },
    key(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (e.key === 'r' || e.key === 'R') { doReset(lastFrame); return true; }
      const d = keyStep(e.key);
      return d !== 0 ? setView(d) : false;
    },
    gesture(g) {
      if (g === 'tap') { doReset(lastFrame); return true; }
      const d = swipeStep(g);
      return d !== 0 ? setView(d) : false;
    },
    unmount() {
      clock?.stop(); clock = null;
      stage?.destroy(); stage = null;
      geo = null; ctx = null;
    },
  };
}

export default createRefreshMeter();
