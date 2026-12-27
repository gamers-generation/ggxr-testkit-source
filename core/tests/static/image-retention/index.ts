// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import {
  blockFor, ghostGone, hudText, initialState, nextPhase, normParams, pressStep, render, restart, score, tick,
  type RetentionState, type Step,
} from './render';

let canvas: HTMLCanvasElement | null = null;
let ctx: TestContext | null = null;
let g2d: CanvasRenderingContext2D | null = null;
let state: RetentionState | undefined;
let dpr = 1;
let timer: ReturnType<typeof setInterval> | null = null;
let onResize: (() => void) | null = null;
let lastKey = '';

const now = (): number => performance.now();

function size(): { w: number; h: number } {
  const d = ctx!.display;
  return { w: Math.max(1, Math.round(d.width * dpr)), h: Math.max(1, Math.round(d.height * dpr)) };
}

function draw(redraw = true): void {
  if (!canvas || !g2d || !ctx || !state) return;
  const { w, h } = size();
  state = { ...state, blockPx: blockFor(w, h, state.blockPxParam) };
  if (redraw) {
    const key = `${w}x${h}|${state.phase}|${state.greyCode}|${state.blockPxParam}`;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    if (key !== lastKey) {
      lastKey = key;
      g2d.imageSmoothingEnabled = false;
      g2d.putImageData(new ImageData(render(w, h, state) as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
    }
  }
  ctx.hud(hudText(state, now()));
}

function apply(st: Step): true {
  state = st.s;
  draw();
  if (st.emit && ctx) ctx.log('score:retention', score(state));
  ctx?.log('image-retention', { phase: state.phase });
  return true;
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    dpr = context.display.dpr || 1;
    canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100vw;height:100vh;margin:0;padding:0;border:0';
    const c = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' } as CanvasRenderingContext2DSettings);
    if (!c) throw new Error('2D canvas context unavailable');
    g2d = c;
    el.appendChild(canvas);
    state = initialState(context.params, now());
    lastKey = '';
    onResize = () => {
      if (ctx) {
        ctx.display.width = window.innerWidth || ctx.display.width;
        ctx.display.height = window.innerHeight || ctx.display.height;
        dpr = window.devicePixelRatio || dpr;
      }
      lastKey = '';
      draw();
    };
    window.addEventListener('resize', onResize);
    draw();
    timer = setInterval(() => {
      if (!state) return;
      const st = tick(state, now());
      if (st.s !== state) apply(st); else draw(false);
    }, 250);
  },
  busy: () => (state && state.phase !== 'done' ? 'The image retention test is timing this display' : null),
  update(params) {
    if (!state) return;
    const n = normParams(params);
    state = { ...state, burnSecTarget: n.burnSecTarget, blockPxParam: n.blockPxParam, greyCode: n.greyCode };
    draw();
  },
  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || !state) return false;
    const k = e.key;
    if (k === ' ' || k === 'Spacebar') return apply(nextPhase(state, now()));
    if (k === 'r' || k === 'R') { state = restart(state, now()); lastKey = ''; return apply({ s: state, emit: false }); }
    if (k === 'g' || k === 'G') {
      if (state.phase !== 'check') return false;
      return apply(ghostGone(state, now()));
    }
    if (/^[1-6]$/.test(k)) {
      if (state.phase !== 'check') return false;
      return apply({ s: pressStep(state, Number(k), now()), emit: false });
    }
    return false;
  },
  gesture(g) {
    if (!state || g !== 'tap') return false;
    return apply(nextPhase(state, now()));
  },
  unmount() {
    if (timer) clearInterval(timer);
    timer = null;
    if (onResize) window.removeEventListener('resize', onResize);
    onResize = null;
    canvas?.remove();
    canvas = null; g2d = null; ctx = null; state = undefined;
  },
};
export default mod;
