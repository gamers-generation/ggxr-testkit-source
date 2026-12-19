// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { CanvasHost } from '../common';
import { layoutBoard, layoutMeasure, paintBoard, paintMeasure } from '../../../fov/pattern';

export type View = 'measure' | 'board';

let host: CanvasHost | null = null;
let ctx: TestContext | null = null;
let view: View = 'measure';
let markerPct = 6;
let cols = 9;
let rows = 6;

const num = (v: unknown, d: number, lo: number, hi: number): number => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);

function readParams(p: Record<string, unknown>): void {
  view = p.view === 'board' ? 'board' : 'measure';
  markerPct = num(p.markerPct, 6, 3, 15);
  cols = Math.round(num(p.cols, 9, 4, 20));
  rows = Math.round(num(p.rows, 6, 3, 14));
}

function draw(g: CanvasRenderingContext2D, w: number, h: number): void {
  if (view === 'board') {
    const l = layoutBoard(w, h, cols, rows);
    paintBoard(g, l);
    ctx?.hud(`FOV camera: calibration board ${cols}x${rows} inner corners, square ${l.squarePx} px (T = markers)`);
  } else {
    const l = layoutMeasure(w, h, markerPct);
    paintMeasure(g, l);
    ctx?.hud(`FOV camera: markers ${l.markerPx} px on ${w}x${h} (T = calibration board)`);
  }
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    readParams(context.params);
    host = new CanvasHost(el, context, draw);
  },
  update(params) { readParams(params); host?.redraw(); },
  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.key === 't' || e.key === 'T') { view = view === 'measure' ? 'board' : 'measure'; host?.redraw(); return true; }
    return false;
  },
  unmount() { host?.destroy(); host = null; ctx = null; },
};

export default mod;
