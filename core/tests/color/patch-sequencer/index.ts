// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, TestContext, TestModule } from '../../../types';
import { mountCanvas, type Stage } from '../shared';
import {
  buildSet, hudText, paintPatch, paintSync, patchesToCsv, sanitizeSeq, seqGoTo, seqStart, seqStep, seqTick,
  parseCustomList, WINDOW_AREAS,
  type DisplayMode, type Patch, type PaintOpts, type SeqOpts, type SeqState, type Surround,
} from './patches';

let ctx: TestContext | null = null;
let stage: Stage | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let patches: Patch[] = [];
let opts: SeqOpts = sanitizeSeq({ count: 0, dwell: 3, syncMs: 0, auto: false, loop: true });
let state: SeqState = seqStart(opts);
let paint: PaintOpts = { mode: 'full', areaPct: 18, surround: 'black' };
let lastTick = 0;

function readParams(p: Record<string, unknown>): void {
  patches = buildSet(p.set, p.custom);
  if (p.set === 'custom') {
    const r = parseCustomList(p.custom);
    if (r.errors.length) ctx?.log('custom-list-errors', r.errors);
    if (!r.patches.length) ctx?.log('custom-list-empty', 'falling back to greyscale 10%');
  }
  opts = sanitizeSeq({ count: patches.length, dwell: p.dwell, syncMs: p.syncMs, auto: p.auto, loop: p.loop });
  const area = Number(p.windowArea);
  paint = {
    mode: (p.mode === 'window' ? 'window' : 'full') as DisplayMode,
    areaPct: (WINDOW_AREAS as readonly number[]).includes(area) ? area : 18,
    surround: (p.surround === 'grey50' ? 'grey50' : 'black') as Surround,
  };
}

function draw(g: CanvasRenderingContext2D, w: number, h: number): void {
  if (state.phase === 'sync' || patches.length === 0) { paintSync(g, w, h); return; }
  paintPatch(g, w, h, patches[state.index].rgb, paint);
}

function refresh(): void {
  if (!ctx || patches.length === 0) return;
  stage?.redraw();
  ctx.hud(hudText(patches[state.index], state, opts));
}

function exportCsv(): void {
  const csv = patchesToCsv(patches);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'ggxr-patch-list.csv';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  ctx?.log('csv-export', { patches: patches.length });
}

function step(dir: 1 | -1): void {
  state = seqStep(state, dir, opts);
  refresh();
  ctx?.log('patch', { index: state.index, name: patches[state.index]?.name });
}

function togglePause(): void {
  const on = state.paused; // currently paused -> resume
  opts = { ...opts, auto: on };
  state = { ...state, paused: !on };
  if (on && state.phase === 'show' && state.remaining <= 0) state = { ...state, remaining: opts.dwell };
  refresh();
}

function tick(): void {
  if (!ctx) return;
  const now = performance.now();
  const dt = (now - lastTick) / 1000;
  lastTick = now;
  const before = state;
  state = seqTick(state, dt, opts);
  if (state.index !== before.index || state.phase !== before.phase || state.paused !== before.paused) refresh();
  else if (patches.length) ctx.hud(hudText(patches[state.index], state, opts));
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    readParams(context.params);
    state = seqStart(opts);
    stage = mountCanvas(el, context, draw);
    lastTick = performance.now();
    timer = setInterval(tick, 100);
    refresh();
  },

  busy: () => (opts.auto && !state.paused ? 'A patch sequence is running (press P to pause)' : null),

  update(params) {
    const keepIndex = state.index;
    readParams(params);
    state = seqGoTo(seqStart(opts), keepIndex, opts);
    state = { ...state, paused: !opts.auto };
    refresh();
  },

  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    switch (e.key) {
      case ' ': case 'Spacebar': case 'ArrowRight': step(1); return true;
      case 'ArrowLeft': step(-1); return true;
      case 'p': case 'P': togglePause(); return true;
      case 'e': case 'E': exportCsv(); return true;
      default: return false;
    }
  },

  gesture(g: Gesture) {
    if (g === 'swipe-left') { step(1); return true; }
    if (g === 'swipe-right') { step(-1); return true; }
    if (g === 'tap') { togglePause(); return true; }
    return false;
  },

  unmount() {
    if (timer) clearInterval(timer);
    timer = null;
    stage?.dispose();
    stage = null;
    ctx = null;
  },
};

export default mod;
