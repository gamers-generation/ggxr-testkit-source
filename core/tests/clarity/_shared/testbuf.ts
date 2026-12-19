// SPDX-License-Identifier: GPL-3.0-only
import type { Op } from './ops';

export interface Buf { w: number; h: number; data: Uint8ClampedArray }

export function parseColor(c: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  if (!m) throw new Error('bad colour ' + c);
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function fill(b: Buf, x: number, y: number, w: number, h: number, c: string): void {
  const [r, g, bl] = parseColor(c);
  const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(b.w, x + w), y1 = Math.min(b.h, y + h);
  for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
    const i = (yy * b.w + xx) * 4;
    b.data[i] = r; b.data[i + 1] = g; b.data[i + 2] = bl; b.data[i + 3] = 255;
  }
}

export function makeBuf(w: number, h: number, c = '#000000'): Buf {
  const b = { w, h, data: new Uint8ClampedArray(w * h * 4) };
  fill(b, 0, 0, w, h, c);
  return b;
}

/** Rasterise only the pixel-exact ops (rect, tile) in order. Text/star/poly/image are skipped. */
export function rasterRects(b: Buf, ops: Op[]): Buf {
  for (const op of ops) {
    if (op.k === 'rect') fill(b, op.x, op.y, op.w, op.h, op.c);
    else if (op.k === 'tile') {
      for (let yy = Math.max(0, op.y); yy < Math.min(b.h, op.y + op.h); yy++)
        for (let xx = Math.max(0, op.x); xx < Math.min(b.w, op.x + op.w); xx++)
          fill(b, xx, yy, 1, 1, op.px[((yy - op.y) % op.th) * op.tw + ((xx - op.x) % op.tw)]);
    }
  }
  return b;
}

export function px(b: Buf, x: number, y: number): string {
  const i = (y * b.w + x) * 4;
  return '#' + [b.data[i], b.data[i + 1], b.data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('');
}

export const SIZES: [number, number][] = [[1920, 1080], [1920, 1200], [3840, 2160]];
