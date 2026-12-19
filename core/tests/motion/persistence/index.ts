// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture } from '../../../types';
import { createMotionTest, type FrameInfo, type Scene, type SceneApi, type SceneEnv, type Surface } from '../_pursuit/host';
import {
  BFI_MODES, BAND_GREYS, OBJECT_GREYS, Mover, bfiBlack, bfiFlickerHz, cycle, formatHz, loopX, matrixLayout,
  numParam, paramsForSpeed, parseBfi, shipPolygon, speedFromParams, stepSpeed, type BfiMode, type MatrixLayout,
} from '../_pursuit/math';

const hex = (v: number) => '#' + v.toString(16).padStart(2, '0').repeat(3);

class PersistenceScene implements Scene {
  private mover = new Mover();
  private lay: MatrixLayout | null = null;
  private sprites: Surface[] = [];
  private lastX: Float64Array = new Float64Array(0);
  private bfi: BfiMode = 'off';
  private frames = 0;
  private lastBlack = false;
  private hz = 60;

  layout(env: SceneEnv, f: FrameInfo): void {
    const lay = matrixLayout(env.w, env.h, numParam(env.params, 'size', 0));
    this.lay = lay;
    this.bfi = parseBfi(env.params.bfi);
    this.hz = f.hz;
    this.mover.configure({ span: lay.span, speed: speedFromParams(env.params), locked: true, hz: f.hz }, f.mt);
    // One pre-rendered ship per object grey (exact fill, no outline so the interior stays at the stated code).
    this.sprites = OBJECT_GREYS.map((grey) => {
      const s = env.makeSurface(lay.size, lay.size);
      const g = s.g;
      g.fillStyle = hex(grey);
      g.beginPath();
      const pts = shipPolygon(lay.size);
      g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
      g.closePath();
      g.fill();
      return s;
    });
    this.lastX = new Float64Array(lay.objects.length).fill(Number.NaN);
    this.fullDraw(env);
  }

  private fullDraw(env: SceneEnv): void {
    const lay = this.lay!, g = env.g;
    g.imageSmoothingEnabled = false;
    for (const b of lay.bands) {
      g.fillStyle = hex(b.bg);
      g.fillRect(0, b.y, env.w, b.h);
    }
    const px = this.mover.px;
    for (let i = 0; i < lay.objects.length; i++) {
      const o = lay.objects[i];
      const x = loopX(px, o.phase, lay.span, lay.size);
      g.drawImage(this.sprites[o.col].canvas, x, o.y);
      this.lastX[i] = x;
    }
    env.drawStrip();
  }

  frame(env: SceneEnv, f: FrameInfo): void {
    const lay = this.lay!, g = env.g;
    const px = this.mover.next(f.mt, f.idx);
    this.frames = f.frame;
    if (this.bfi !== 'off') {
      const black = bfiBlack(f.idx ?? f.frame, this.bfi);
      if (black) {
        g.fillStyle = '#000000';
        g.fillRect(0, 0, env.w, env.h);
      } else {
        this.fullDraw(env);
      }
      this.lastBlack = black;
      return;
    }
    for (let i = 0; i < lay.objects.length; i++) {
      const o = lay.objects[i];
      const old = this.lastX[i];
      if (!Number.isNaN(old)) {
        const x0 = old < 0 ? 0 : old, x1 = Math.min(env.w, old + lay.size);
        if (x1 > x0) { g.fillStyle = hex(o.bg); g.fillRect(x0, o.y, x1 - x0, lay.size); }
      }
      const x = loopX(px, o.phase, lay.span, lay.size);
      g.drawImage(this.sprites[o.col].canvas, x, o.y);
      this.lastX[i] = x;
    }
  }

  hzChanged(hz: number, f: FrameInfo): void {
    this.hz = hz;
    this.mover.setHz(hz, f.mt);
  }

  readout(f: FrameInfo): { hud: string; lines: string[] } {
    const m = this.mover;
    const bfi = this.bfi === 'off'
      ? 'BFI off'
      : `BFI ${this.bfi === 'half' ? '1 of 2' : '1 of 4'} frames black, full-screen flicker ${formatHz(bfiFlickerHz(f.hz, this.bfi))} Hz`;
    const l1 = `LOCKED ${m.step} px/frame (${formatHz(m.step * f.hz)} px/s) | ${bfi}`;
    const l2 = `objects ${OBJECT_GREYS.join('/')} (left to right) on bands ${BAND_GREYS.join('/')} (top to bottom)`;
    return { hud: `${m.speed} px/s, ${m.step} px/frame | ${bfi}`, lines: [l1, l2] };
  }

  logData(f: FrameInfo): unknown {
    return { pxPerFrame: this.mover.step, hz: Number(f.hz.toFixed(2)), speed: this.mover.speed, bfi: this.bfi, black: this.lastBlack, frame: this.frames };
  }

  key(e: KeyboardEvent, api: SceneApi): boolean {
    if (e.key === 'ArrowRight') return this.speed(api, 1);
    if (e.key === 'ArrowLeft') return this.speed(api, -1);
    if (e.key === 'b' || e.key === 'B') return this.cycleBfi(api);
    return false;
  }

  /** swipe-left = faster, swipe-right = slower, swipe-up / swipe-down = cycle BFI mode. */
  gesture(g: Gesture, api: SceneApi): boolean {
    if (g === 'swipe-left') return this.speed(api, 1);
    if (g === 'swipe-right') return this.speed(api, -1);
    if (g === 'swipe-up' || g === 'swipe-down') return this.cycleBfi(api);
    return false;
  }

  private speed(api: SceneApi, d: 1 | -1): boolean {
    api.set(paramsForSpeed(stepSpeed(speedFromParams(api.params), d)));
    return true;
  }

  private cycleBfi(api: SceneApi): boolean {
    api.set({ bfi: BFI_MODES[cycle(BFI_MODES.indexOf(parseBfi(api.params.bfi)), 1, BFI_MODES.length)] });
    return true;
  }
}

export default createMotionTest({ logEvent: 'persistence', create: () => new PersistenceScene() });
