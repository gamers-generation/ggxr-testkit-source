// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture } from '../../../types';
import { createMotionTest, type FrameInfo, type Scene, type SceneApi, type SceneEnv } from '../_pursuit/host';
import {
  Mover, clamp, coincidenceFrames, formatHz, numParam, paramsForSpeed, speedFromParams, stepSpeed, syncLayout,
  syncSpan, tickPitch, wrap, lockedStep, type SyncLayout,
} from '../_pursuit/math';

// Exact colour codes.
export const COLORS = {
  background: '#000000',   // (0,0,0)
  marker: '#ffffff',       // (255,255,255)
  tick: '#ffffff',         // (255,255,255), 1 px wide
  grid: '#00ffff',         // (0,255,255), 1 px wide, fixed on screen
  checkerA: '#000000',
  checkerB: '#ffffff',
} as const;
export const CHECKER_CELL = 8;
export const MARKER_WIDTH_DIV = 12; // marker width = pitch / 12 (min 2)

export function markerWidth(pitch: number): number {
  return Math.max(2, Math.round(pitch / MARKER_WIDTH_DIV));
}

class SyncScene implements Scene {
  private mover = new Mover();
  private lay: SyncLayout | null = null;
  private markerPitch = 96;
  private tick = 32;
  private hz = 60;

  layout(env: SceneEnv, f: FrameInfo): void {
    const p = env.params;
    const lay = syncLayout(env.h);
    this.lay = lay;
    const speed = speedFromParams(p);
    this.hz = f.hz;
    this.markerPitch = clamp(Math.round(numParam(p, 'markerPitch', 96)), 8, 2000);
    this.tick = tickPitch(lockedStep(speed, f.hz), numParam(p, 'tickPitch', 0));
    this.mover.configure({
      span: syncSpan(this.markerPitch, this.tick), speed, dir: p.dir === 'left' ? -1 : 1,
      locked: p.lock !== false, hz: f.hz,
    }, f.mt);
    this.retick(env, f);
  }

  /** Static rows + first moving draw (called from layout and when the step changes the auto pitch). */
  private retick(env: SceneEnv, _f: FrameInfo): void {
    const g = env.g, lay = this.lay!;
    g.imageSmoothingEnabled = false;
    g.fillStyle = COLORS.background;
    g.fillRect(0, 0, env.w, env.h - lay.strip);
    // Fixed 1 px grid row at the same pitch as the moving ticks.
    g.fillStyle = COLORS.grid;
    const gh = lay.grid.h;
    for (let x = 0, n = 0; x < env.w; x += this.tick, n++) g.fillRect(x, lay.grid.y, 1, n % 5 === 0 ? gh : gh >> 1);
    // Fixed checkerboard row.
    const c = lay.checker;
    g.fillStyle = COLORS.checkerB;
    for (let y = 0, j = 0; y < c.h; y += CHECKER_CELL, j++) {
      for (let x = (j & 1) * CHECKER_CELL; x < env.w; x += 2 * CHECKER_CELL) {
        g.fillRect(x, c.y + y, Math.min(CHECKER_CELL, env.w - x), Math.min(CHECKER_CELL, c.h - y));
      }
    }
    this.drawMoving(env, this.mover.px);
  }

  private drawMoving(env: SceneEnv, px: number): void {
    const g = env.g, lay = this.lay!, w = env.w;
    const m = lay.markers, t = lay.ticks;
    g.fillStyle = COLORS.background;
    g.fillRect(0, m.y, w, m.h + t.h);
    // Equally spaced vertical markers.
    const mp = this.markerPitch, mw = markerWidth(mp);
    g.fillStyle = COLORS.marker;
    for (let x = px - mp * Math.ceil(px / mp); x < w; x += mp) g.fillRect(x, m.y, mw, m.h);
    // 1 px ticks every `tick` px; every 5th (counted from the loop origin) is tall.
    const tp = this.tick;
    g.fillStyle = COLORS.tick;
    let n = -Math.ceil(px / tp);
    for (let x = px + n * tp; x < w; x += tp, n++) {
      g.fillRect(x, t.y, 1, ((n % 5) + 5) % 5 === 0 ? t.h : t.h >> 1);
    }
  }

  frame(env: SceneEnv, f: FrameInfo): void {
    this.drawMoving(env, this.mover.next(f.mt, f.idx));
  }

  /** The auto tick pitch depends on the step, so rebuild the whole layout (position is kept). */
  hzChanged(_hz: number, f: FrameInfo, env: SceneEnv): void {
    this.layout(env, f);
  }

  readout(f: FrameInfo): { hud: string; lines: string[] } {
    const m = this.mover;
    const motion = m.locked
      ? `LOCKED ${m.step} px/frame = ${formatHz(m.step * f.hz)} px/s`
      : `TIME-BASED ${m.speed} px/s (${(m.speed / this.hz).toFixed(3)} px/frame)`;
    const coin = m.locked ? ` | ticks meet the fixed grid every ${coincidenceFrames(this.tick, m.step)} frames` : '';
    const l1 = `${motion} | ${m.dir > 0 ? 'right' : 'left'} | markers ${this.markerPitch} px, ticks ${this.tick} px${coin}`;
    const l2 = 'rows: markers, moving ticks (white), fixed grid ticks (cyan), fixed checkerboard';
    return { hud: `${motion} | ticks ${this.tick} px`, lines: [l1, l2] };
  }

  logData(f: FrameInfo): unknown {
    return {
      pxPerFrame: this.mover.locked ? this.mover.step : this.mover.speed / this.hz,
      hz: Number(f.hz.toFixed(2)), speed: this.mover.speed, tick: this.tick, markerPitch: this.markerPitch,
      phase: wrap(this.mover.pos, this.tick),
    };
  }

  key(e: KeyboardEvent, api: SceneApi): boolean {
    switch (e.key) {
      case 'ArrowRight': return this.speed(api, 1);
      case 'ArrowLeft': return this.speed(api, -1);
      case 'l': case 'L': api.set({ lock: api.params.lock === false }); return true;
      case 'd': case 'D': api.set({ dir: api.params.dir === 'left' ? 'right' : 'left' }); return true;
      default: return false;
    }
  }

  /** swipe-left = faster, swipe-right = slower, swipe-up / swipe-down = reverse direction. */
  gesture(g: Gesture, api: SceneApi): boolean {
    if (g === 'swipe-left') return this.speed(api, 1);
    if (g === 'swipe-right') return this.speed(api, -1);
    if (g === 'swipe-up' || g === 'swipe-down') {
      api.set({ dir: api.params.dir === 'left' ? 'right' : 'left' });
      return true;
    }
    return false;
  }

  private speed(api: SceneApi, d: 1 | -1): boolean {
    api.set(paramsForSpeed(stepSpeed(speedFromParams(api.params), d)));
    return true;
  }
}

export default createMotionTest({ logEvent: 'sync-track', create: () => new SyncScene() });
