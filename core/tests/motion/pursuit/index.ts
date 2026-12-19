// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture } from '../../../types';
import { createMotionTest, type FrameInfo, type Scene, type SceneApi, type SceneEnv, type Surface } from '../_pursuit/host';
import {
  Mover, clamp, cycle, effectiveSpeed, formatHz, numParam, paramsForSpeed, speedFromParams,
  stepSpeed, stripHeight,
} from '../_pursuit/math';
import { BG_KINDS, BG_LABELS, paintBackground, parseBg, type BgKind } from '../_pursuit/textures';
// `?inline` embeds the real badge PNG as a data: URL (allowed by the renderer CSP img-src).
import badgeUrl from '../../../assets/gg_badge.png?inline';

const PAD = 4;        // erase margin around the object (covers the tracking-aid lines)
const GAP_DIV = 8;    // gap between object and tracking lines = size / 8

/** Object geometry for a surface: size is clamped so the object fits the path. */
export function objectGeometry(w: number, h: number, sizeParam: number): { size: number; y: number; pathH: number; span: number } {
  const pathH = h - stripHeight(h);
  const size = clamp(Math.round(sizeParam), 16, Math.max(16, Math.floor(pathH * 0.8)));
  return { size, y: Math.round((pathH - size) / 2), pathH, span: w + size };
}

class PursuitScene implements Scene {
  private mover = new Mover();
  private bg: Surface | null = null;
  /** GPU-friendly copies (ImageBitmap) of the pre-rendered canvases; used once ready, canvases are the fallback. */
  private bgSrc: CanvasImageSource | null = null;
  private spriteSrc: CanvasImageSource | null = null;
  private bgKey = '';
  private sprite: Surface | null = null;
  private spriteKey = '';
  private size = 192; private y = 0; private pathH = 0;
  private kind: BgKind = 'checker';
  private track = false;
  private lastX = Number.NaN;
  private hz = 60;

  layout(env: SceneEnv, f: FrameInfo): void {
    const p = env.params;
    const { size, y, pathH, span } = objectGeometry(env.w, env.h, numParam(p, 'size', 192));
    this.size = size; this.y = y; this.pathH = pathH;
    this.kind = parseBg(p.bg);
    this.track = p.tracking === true;
    this.hz = f.hz;
    this.mover.configure({ span, speed: speedFromParams(p), locked: p.lock !== false, hz: f.hz }, f.mt);

    const bgKey = `${this.kind}|${env.w}x${env.h}|${env.dpr}`;
    if (!this.bg || this.bgKey !== bgKey) {
      this.bg = env.makeSurface(env.w, pathH);
      paintBackground(this.bg.g, this.kind, env.w, pathH, env.dpr);
      this.bgKey = bgKey;
      this.bgSrc = this.bg.canvas;
      this.toBitmap(this.bg.canvas, bgKey, (b) => { if (this.bgKey === bgKey) this.bgSrc = b; });
    }
    const spriteKey = `${size}|${env.badge ? 1 : 0}`;
    if (!this.sprite || this.spriteKey !== spriteKey) {
      this.sprite = env.makeSurface(size, size);
      if (env.badge) {
        // Pre-render once at target size; smoothing is only used for this resample.
        this.sprite.g.imageSmoothingEnabled = true;
        this.sprite.g.imageSmoothingQuality = 'high';
        this.sprite.g.drawImage(env.badge, 0, 0, size, size);
        this.sprite.g.imageSmoothingEnabled = false;
      }
      this.spriteKey = spriteKey;
      this.spriteSrc = this.sprite.canvas;
      this.toBitmap(this.sprite.canvas, spriteKey, (b) => { if (this.spriteKey === spriteKey) this.spriteSrc = b; });
    }
    env.g.drawImage(this.bgSrc!, 0, 0);
    this.lastX = Number.NaN;
    this.drawAt(env, this.mover.px - size);
  }

  frame(env: SceneEnv, f: FrameInfo): void {
    this.drawAt(env, this.mover.next(f.mt, f.idx) - this.size);
  }

  private drawAt(env: SceneEnv, x: number): void {
    const g = env.g, size = this.size, w = env.w;
    if (!Number.isNaN(this.lastX)) {
      const x0 = Math.max(0, this.lastX - PAD), x1 = Math.min(w, this.lastX + size + PAD);
      if (x1 > x0) g.drawImage(this.bgSrc!, x0, 0, x1 - x0, this.pathH, x0, 0, x1 - x0, this.pathH);
    }
    if (this.track) {
      const cx = x + (size >> 1);
      const gap = Math.round(size / GAP_DIV);
      const topH = Math.max(0, this.y - gap), botY = Math.min(this.pathH, this.y + size + gap);
      g.fillStyle = '#000000';
      g.fillRect(cx - 2, 0, 4, topH);
      g.fillRect(cx - 2, botY, 4, this.pathH - botY);
      g.fillStyle = '#ffffff';
      g.fillRect(cx - 1, 0, 2, topH);
      g.fillRect(cx - 1, botY, 2, this.pathH - botY);
    }
    // The sprite was resampled once (smoothing on) at its target size; it is blitted 1:1 at an integer x,
    // so smoothing has no effect here and the flag is left off (toggling it per frame was a measured suspect).
    g.drawImage(this.spriteSrc!, x, this.y);
    this.lastX = x;
  }

  private toBitmap(c: HTMLCanvasElement, key: string, done: (b: ImageBitmap) => void): void {
    if (typeof createImageBitmap !== 'function') return;
    void createImageBitmap(c).then((b) => { if (key === this.bgKey || key === this.spriteKey) done(b); else b.close(); }).catch(() => {});
  }

  hzChanged(hz: number, f: FrameInfo): void {
    this.hz = hz;
    this.mover.setHz(hz, f.mt);
  }

  private pxPerFrame(): number {
    return this.mover.locked ? this.mover.step : this.mover.speed / this.hz;
  }

  readout(f: FrameInfo): { hud: string; lines: string[] } {
    const m = this.mover;
    const motion = m.locked
      ? `LOCKED ${m.step} px/frame, effective ${formatHz(effectiveSpeed(m.step, f.hz))} px/s`
      : `TIME-BASED ${m.speed} px/s = ${this.pxPerFrame().toFixed(3)} px/frame (rounded to whole px when drawn)`;
    const l1 = `GG badge ${this.size} px | ${m.speed} px/s | ${motion}`;
    const l2 = `bg: ${BG_LABELS[this.kind]} | tracking aid ${this.track ? 'on' : 'off'}`;
    return { hud: `${m.speed} px/s | ${motion} | bg ${this.kind}`, lines: [l1, l2] };
  }

  logData(f: FrameInfo): unknown {
    return { pxPerFrame: this.pxPerFrame(), hz: Number(f.hz.toFixed(2)), speed: this.mover.speed };
  }

  key(e: KeyboardEvent, api: SceneApi): boolean {
    switch (e.key) {
      case 'ArrowRight': return this.speed(api, 1);
      case 'ArrowLeft': return this.speed(api, -1);
      case 'ArrowDown': return this.bgStep(api, 1);
      case 'ArrowUp': return this.bgStep(api, -1);
      case 'l': case 'L': api.set({ lock: api.params.lock === false }); return true;
      case 't': case 'T': api.set({ tracking: api.params.tracking !== true }); return true;
      default: return false;
    }
  }

  /** swipe-left = faster (next), swipe-right = slower, swipe-up = next background, swipe-down = previous. */
  gesture(g: Gesture, api: SceneApi): boolean {
    if (g === 'swipe-left') return this.speed(api, 1);
    if (g === 'swipe-right') return this.speed(api, -1);
    if (g === 'swipe-up') return this.bgStep(api, 1);
    if (g === 'swipe-down') return this.bgStep(api, -1);
    return false;
  }

  private speed(api: SceneApi, d: 1 | -1): boolean {
    api.set(paramsForSpeed(stepSpeed(speedFromParams(api.params), d)));
    return true;
  }

  private bgStep(api: SceneApi, d: number): boolean {
    api.set({ bg: BG_KINDS[cycle(BG_KINDS.indexOf(parseBg(api.params.bg)), d, BG_KINDS.length)] });
    return true;
  }
}

export default createMotionTest({ logEvent: 'pursuit', badgeUrl, create: () => new PursuitScene() });
