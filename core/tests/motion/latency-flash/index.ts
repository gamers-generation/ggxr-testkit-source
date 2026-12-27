// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { startFrameClock, type FrameClock, type FrameSample } from '../../../runner/frameclock';
import { keyStep, swipeStep, wrap } from '../_timing/input';
import { createStage, type Stage } from '../_timing/stage';
import {
  DEFAULT_HOLD_MS, FlashController, MODES, clampInterval, cornerRect, type Corner, type FlashMode,
} from './flash';

export const IDLE_HINT = 'Space / tap = flash \u00b7 \u2190/\u2192 = full-screen or corner \u00b7 max 2 Hz';

export function createLatencyFlash(): TestModule {
  let ctx: TestContext | null = null;
  let stage: Stage | null = null;
  let clock: FrameClock | null = null;
  const flash = new FlashController();
  let mode: FlashMode = 'full';
  let corner: Corner = 'br';
  let patchCss = 120;
  let drawnWhite: boolean | null = null;

  function paint(): void {
    if (!stage) return;
    const { g, w, h } = stage;
    const white = flash.isWhite;
    g.fillStyle = '#000000';
    g.fillRect(0, 0, w, h);
    if (white) {
      g.fillStyle = '#ffffff';
      if (mode === 'full') g.fillRect(0, 0, w, h);
      else {
        const r = cornerRect(corner, w, h, Math.round(patchCss * stage.dpr));
        g.fillRect(r.x, r.y, r.w, r.h);
      }
    }
    drawnWhite = white;
  }

  function onFrame(s: FrameSample): void {
    if (!ctx || !stage) return;
    const step = flash.update(s.t);
    if (step.started) {
      // Logged with the rAF timestamp of the first white frame.
      ctx.log('flash', { t: s.t, frame: s.frame });
      ctx.hud(`flash #${flash.count}  mode ${mode}${flash.options.auto ? `  every ${flash.options.intervalMs} ms` : ''}`);
    }
    if (step.rejected) ctx.hud(`flash ignored: faster than ${flash.options.rapid ? '10' : '2'} Hz`);
    if (step.white !== drawnWhite) paint();
  }

  function readParams(p: Record<string, unknown>): void {
    const rapid = p.rapid === true;
    const hold = Number(p.holdMs);
    flash.setOptions({
      rapid,
      auto: p.schedule === true,
      intervalMs: clampInterval(p.intervalMs, rapid),
      holdMs: Number.isFinite(hold) && hold > 0 ? hold : DEFAULT_HOLD_MS,
    });
    mode = p.mode === 'corner' ? 'corner' : 'full';
    const c = String(p.corner);
    corner = c === 'tl' || c === 'tr' || c === 'bl' || c === 'br' ? c : 'br';
    const ps = Number(p.patchPx);
    patchCss = Number.isFinite(ps) && ps >= 8 ? Math.min(1000, ps) : 120;
  }

  function stepMode(d: 1 | -1): boolean {
    mode = MODES[wrap(MODES.indexOf(mode) + d, MODES.length)];
    ctx?.hud(`mode ${mode}`);
    paint();
    return true;
  }

  return {
    mount(el, context) {
      ctx = context;
      readParams(context.params);
      flash.startAtMs = context.startAtMs;
      drawnWhite = null;
      stage = createStage(el, context, () => { paint(); });
      // The hint goes to the HUD only: the pattern stays pure black for photodiode use.
      ctx.hud(IDLE_HINT);
      clock = startFrameClock(onFrame);
    },
    busy: () => (flash.options.auto ? 'A scheduled latency flash run is in progress' : null),
    update(params) { readParams(params); paint(); },
    key(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (e.key === ' ' || e.key === 'Spacebar' || e.key === 'Enter') { flash.request(); return true; }
      const d = keyStep(e.key);
      return d !== 0 ? stepMode(d) : false;
    },
    gesture(g) {
      if (g === 'tap') { flash.request(); return true; }
      const d = swipeStep(g);
      return d !== 0 ? stepMode(d) : false;
    },
    unmount() {
      clock?.stop(); clock = null;
      stage?.destroy(); stage = null; ctx = null;
    },
  };
}

export default createLatencyFlash();
