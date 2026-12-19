// SPDX-License-Identifier: GPL-3.0-only
// Pure logic for the stuck-pixel fixer. All coordinates are integer DEVICE pixels.
import type { RGB3 } from '../_shared/frame';

export const SEQ: readonly { key: string; name: string; rgb: RGB3 }[] = [
  { key: 'R', name: 'Red', rgb: [255, 0, 0] },
  { key: 'G', name: 'Green', rgb: [0, 255, 0] },
  { key: 'B', name: 'Blue', rgb: [0, 0, 255] },
  { key: 'W', name: 'White', rgb: [255, 255, 255] },
  { key: 'K', name: 'Black', rgb: [0, 0, 0] },
];

export const MAX_RATE = 60;
export const DEFAULT_RATE = 30;
export const MIN_SIZE = 4;
export const HANDLE = 32; // corner hit square, centred on the bottom-right corner
export const HANDLE_VIS = 24; // drawn handle outline (outside the patch)
export const HANDLE_CODE = 96;

/** Colour changes per second, clamped to 1..60 (default 30 when not a number). */
export function clampRate(r: unknown): number {
  const n = Number(r);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_RATE;
  return Math.max(1, Math.min(MAX_RATE, n));
}

/** Index into SEQ after `elapsedMs` of running at `rate` colour changes per second. */
export function colorIndex(elapsedMs: number, rate: number): number {
  return Math.floor((elapsedMs * rate) / 1000 + 1e-9) % SEQ.length;
}

export interface Rect { x: number; y: number; w: number; h: number }

export function clampRect(r: Rect, W: number, H: number): Rect {
  const w = Math.max(MIN_SIZE, Math.min(W, Math.round(r.w)));
  const h = Math.max(MIN_SIZE, Math.min(H, Math.round(r.h)));
  return { w, h, x: Math.max(0, Math.min(W - w, Math.round(r.x))), y: Math.max(0, Math.min(H - h, Math.round(r.y))) };
}

export function formatRemaining(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export interface FixerOptions { rate: number; minutes: number; size: number; fullscreen: boolean }

export interface DrawRect { x: number; y: number; w: number; h: number; rgb: RGB3 }

type Drag = { kind: 'move'; dx: number; dy: number } | { kind: 'resize' } | null;

export class Fixer {
  rect: Rect;
  rate: number;
  minutes: number;
  fullscreen: boolean;
  paused = false;
  elapsedMs = 0;
  private drag: Drag = null;

  constructor(public W: number, public H: number, o: FixerOptions) {
    this.rate = clampRate(o.rate);
    this.minutes = Math.max(0, Number(o.minutes) || 0);
    this.fullscreen = o.fullscreen;
    const s = Math.max(MIN_SIZE, Math.round(o.size));
    this.rect = clampRect({ x: Math.floor((W - s) / 2), y: Math.floor((H - s) / 2), w: s, h: s }, W, H);
  }

  setOptions(o: Partial<FixerOptions>): void {
    if (o.rate !== undefined) this.rate = clampRate(o.rate);
    if (o.minutes !== undefined) { this.minutes = Math.max(0, Number(o.minutes) || 0); }
    if (o.fullscreen !== undefined) this.fullscreen = o.fullscreen;
    if (o.size !== undefined) {
      const s = Math.max(MIN_SIZE, Math.round(o.size));
      const cx = this.rect.x + this.rect.w / 2, cy = this.rect.y + this.rect.h / 2;
      this.rect = clampRect({ x: cx - s / 2, y: cy - s / 2, w: s, h: s }, this.W, this.H);
    }
  }

  setScreen(W: number, H: number): void { this.W = W; this.H = H; this.rect = clampRect(this.rect, W, H); }

  get finished(): boolean { return this.minutes > 0 && this.elapsedMs >= this.minutes * 60000; }
  get remainingMs(): number { return this.minutes > 0 ? Math.max(0, this.minutes * 60000 - this.elapsedMs) : Infinity; }
  get index(): number { return this.finished ? SEQ.length - 1 : colorIndex(this.elapsedMs, this.rate); }

  tick(dtMs: number): void { if (!this.paused && !this.finished) this.elapsedMs += Math.max(0, dtMs); }
  restart(): void { this.elapsedMs = 0; this.paused = false; }
  togglePause(): void { this.paused = !this.paused; }
  toggleFullscreen(): void { this.fullscreen = !this.fullscreen; }

  nudge(dx: number, dy: number): void {
    this.rect = clampRect({ ...this.rect, x: this.rect.x + dx, y: this.rect.y + dy }, this.W, this.H);
  }
  /** Grow/shrink around the centre by `step` device pixels per side-length. */
  resizeBy(step: number): void {
    const r = this.rect;
    this.rect = clampRect({ x: r.x - step / 2, y: r.y - step / 2, w: r.w + step, h: r.h + step }, this.W, this.H);
  }

  /** Is (x,y) on the bottom-right resize handle? */
  onHandle(x: number, y: number): boolean {
    const r = this.rect;
    const cx = r.x + r.w, cy = r.y + r.h;
    return x >= cx - HANDLE / 2 && x < cx + HANDLE / 2 && y >= cy - HANDLE / 2 && y < cy + HANDLE / 2;
  }
  inPatch(x: number, y: number): boolean {
    const r = this.rect;
    return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
  }

  pointerDown(x: number, y: number): void {
    if (this.fullscreen) return;
    if (this.onHandle(x, y)) { this.drag = { kind: 'resize' }; return; }
    if (!this.inPatch(x, y)) {
      // jump the patch centre to the pointer, then drag from there
      this.rect = clampRect({ ...this.rect, x: x - this.rect.w / 2, y: y - this.rect.h / 2 }, this.W, this.H);
    }
    this.drag = { kind: 'move', dx: x - this.rect.x, dy: y - this.rect.y };
  }
  pointerMove(x: number, y: number): void {
    if (!this.drag) return;
    if (this.drag.kind === 'move') {
      this.rect = clampRect({ ...this.rect, x: x - this.drag.dx, y: y - this.drag.dy }, this.W, this.H);
    } else {
      this.rect = clampRect({ ...this.rect, w: x - this.rect.x, h: y - this.rect.y }, this.W, this.H);
    }
  }
  pointerUp(): void { this.drag = null; }
  get dragging(): boolean { return this.drag !== null; }

  /** Painter's-order rectangle list for the current frame. */
  rects(): DrawRect[] {
    const out: DrawRect[] = [{ x: 0, y: 0, w: this.W, h: this.H, rgb: [0, 0, 0] }];
    const c = SEQ[this.index].rgb;
    if (this.fullscreen) {
      out.push({ x: 0, y: 0, w: this.W, h: this.H, rgb: c });
      return out;
    }
    const r = this.rect;
    out.push({ ...r, rgb: c });
    if (!this.finished) {
      const hc: RGB3 = [HANDLE_CODE, HANDLE_CODE, HANDLE_CODE];
      const hx = r.x + r.w, hy = r.y + r.h, s = HANDLE_VIS;
      out.push({ x: hx, y: hy, w: s, h: 1, rgb: hc }, { x: hx, y: hy + s - 1, w: s, h: 1, rgb: hc },
        { x: hx, y: hy, w: 1, h: s, rgb: hc }, { x: hx + s - 1, y: hy, w: 1, h: s, rgb: hc });
    }
    return out;
  }

  hud(): string {
    const c = SEQ[this.index];
    const t = this.minutes > 0 ? (this.finished ? 'finished' : `${formatRemaining(this.remainingMs)} left`) : 'no timer';
    const r = this.rect;
    const area = this.fullscreen ? `full screen ${this.W}x${this.H}` : `patch ${r.w}x${r.h} at ${r.x},${r.y}`;
    return `${c.name}  ${this.rate} Hz  ${area}  ${t}${this.paused ? '  PAUSED' : ''}`;
  }
}
