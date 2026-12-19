// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, TestContext, TestModule } from '../../../types';
import { CanvasHost, clamp } from '../common';
import { MODES, renderSbs, type Mode, type SbsState } from './geometry';

let host: CanvasHost | null = null;
let ctx: TestContext | null = null;
let st: SbsState = { mode: 'full', disparity: 6, swap: false };

const asMode = (v: unknown): Mode => (MODES as string[]).includes(String(v)) ? (v as Mode) : 'full';

function readParams(p: Record<string, unknown>): void {
  const d = Math.round(Number(p.disparity));
  st = { ...st, mode: asMode(p.mode), disparity: Number.isFinite(d) ? clamp(d, 1, 40) : 6 };
}

function redraw(): void {
  host?.redraw();
  if (host && ctx) {
    const ew = Math.floor(host.w / 2);
    ctx.hud(`${st.mode === 'full' ? 'Full' : 'Half'} SBS  frame ${host.w}x${host.h}  each half ${ew} px${host.w % 2 ? ' (+1 px black seam)' : ''}  disparity step ${st.disparity} px${st.swap ? '  EYES SWAPPED' : ''}`);
  }
}

function cycle(d: 1 | -1): void {
  const i = MODES.indexOf(st.mode);
  st = { ...st, mode: MODES[(i + d + MODES.length) % MODES.length] };
  ctx?.log('mode', { mode: st.mode });
  redraw();
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    readParams(context.params);
    host = new CanvasHost(el, context, (g, w, h) => renderSbs(g, w, h, st));
    redraw();
  },
  update(params) { readParams(params); redraw(); },
  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    switch (e.key) {
      case ' ': case 'Spacebar': case 'ArrowRight': cycle(1); return true;
      case 'ArrowLeft': cycle(-1); return true;
      case 's': case 'S': st = { ...st, swap: !st.swap }; redraw(); return true;
      case '+': case '=': st = { ...st, disparity: clamp(st.disparity + 1, 1, 40) }; redraw(); return true;
      case '-': case '_': st = { ...st, disparity: clamp(st.disparity - 1, 1, 40) }; redraw(); return true;
      default: return false;
    }
  },
  gesture(g: Gesture) {
    if (g === 'swipe-left' || g === 'tap') { cycle(1); return true; }
    if (g === 'swipe-right') { cycle(-1); return true; }
    return false;
  },
  unmount() {
    host?.destroy();
    host = null; ctx = null;
  },
};

export default mod;
