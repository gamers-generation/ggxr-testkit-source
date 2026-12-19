// SPDX-License-Identifier: GPL-3.0-only
// Test helper: a software "canvas" that records fillRect into an RGBA buffer, so unit tests can
// assert exact device-pixel codes without a DOM (equivalent to reading an OffscreenCanvas).
import type { PaintTarget } from './shared';

export class Raster implements PaintTarget {
  fillStyle: string | CanvasGradient | CanvasPattern = '#000000';
  imageSmoothingEnabled = true;
  readonly data: Uint8Array;
  constructor(readonly w: number, readonly h: number) {
    this.data = new Uint8Array(w * h * 3);
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    if (![x, y, w, h].every(Number.isInteger)) throw new Error(`non-integer rect ${x},${y},${w},${h}`);
    const m = /^#([0-9a-f]{6})$/.exec(String(this.fillStyle));
    if (!m) throw new Error(`bad fillStyle ${String(this.fillStyle)}`);
    const v = parseInt(m[1], 16);
    const r = v >> 16, g = (v >> 8) & 255, b = v & 255;
    for (let yy = Math.max(0, y); yy < Math.min(this.h, y + h); yy++) {
      for (let xx = Math.max(0, x); xx < Math.min(this.w, x + w); xx++) {
        const o = (yy * this.w + xx) * 3;
        this.data[o] = r; this.data[o + 1] = g; this.data[o + 2] = b;
      }
    }
  }
  px(x: number, y: number): [number, number, number] {
    const o = (y * this.w + x) * 3;
    return [this.data[o], this.data[o + 1], this.data[o + 2]];
  }
}

export const SIZES: [number, number][] = [[1920, 1080], [1920, 1200], [3840, 2160]];
