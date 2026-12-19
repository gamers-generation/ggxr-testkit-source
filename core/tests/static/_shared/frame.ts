// SPDX-License-Identifier: GPL-3.0-only
// Pure RGBA frame buffer + tiny 5x7 bitmap font for the static pixel tests.
// Original design. Everything is integer device-pixel work; no DOM, no smoothing.

export type RGB3 = readonly [number, number, number];

export const gray = (c: number): RGB3 => [c, c, c];

const LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const pack = (r: number, g: number, b: number): number =>
  (LE ? ((255 << 24) | (b << 16) | (g << 8) | r) : ((r << 24) | (g << 16) | (b << 8) | 255)) >>> 0;

export class Frame {
  readonly data: Uint8ClampedArray;
  private readonly u32: Uint32Array;
  constructor(readonly w: number, readonly h: number) {
    const buf = new ArrayBuffer(w * h * 4);
    this.data = new Uint8ClampedArray(buf);
    this.u32 = new Uint32Array(buf);
    this.u32.fill(pack(0, 0, 0));
  }
  fill(c: RGB3): void { this.u32.fill(pack(c[0], c[1], c[2])); }
  /** Fill [x, x+rw) x [y, y+rh), clipped to the frame. */
  rect(x: number, y: number, rw: number, rh: number, c: RGB3): void {
    const x0 = Math.max(0, x), y0 = Math.max(0, y);
    const x1 = Math.min(this.w, x + rw), y1 = Math.min(this.h, y + rh);
    if (x1 <= x0 || y1 <= y0) return;
    const v = pack(c[0], c[1], c[2]);
    for (let yy = y0; yy < y1; yy++) this.u32.fill(v, yy * this.w + x0, yy * this.w + x1);
  }
  px(x: number, y: number, c: RGB3): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.u32[y * this.w + x] = pack(c[0], c[1], c[2]);
  }
  get(x: number, y: number): [number, number, number] {
    const i = (y * this.w + x) * 4;
    return [this.data[i], this.data[i + 1], this.data[i + 2]];
  }
  /** 1 px outline of a rectangle. */
  outline(x: number, y: number, rw: number, rh: number, c: RGB3): void {
    this.rect(x, y, rw, 1, c); this.rect(x, y + rh - 1, rw, 1, c);
    this.rect(x, y, 1, rh, c); this.rect(x + rw - 1, y, 1, rh, c);
  }
}

/** Read pixel from an RGBA buffer of width w. */
export function pixelAt(data: Uint8ClampedArray, w: number, x: number, y: number): [number, number, number] {
  const i = (y * w + x) * 4;
  return [data[i], data[i + 1], data[i + 2]];
}

const G: Record<string, string> = {
  '0': '01110/10001/10011/10101/11001/10001/01110',
  '1': '00100/01100/00100/00100/00100/00100/01110',
  '2': '01110/10001/00001/00010/00100/01000/11111',
  '3': '11110/00001/00001/01110/00001/00001/11110',
  '4': '00010/00110/01010/10010/11111/00010/00010',
  '5': '11111/10000/11110/00001/00001/10001/01110',
  '6': '00110/01000/10000/11110/10001/10001/01110',
  '7': '11111/00001/00010/00100/01000/01000/01000',
  '8': '01110/10001/10001/01110/10001/10001/01110',
  '9': '01110/10001/10001/01111/00001/00010/01100',
  A: '01110/10001/10001/11111/10001/10001/10001',
  B: '11110/10001/10001/11110/10001/10001/11110',
  C: '01110/10001/10000/10000/10000/10001/01110',
  D: '11110/10001/10001/10001/10001/10001/11110',
  E: '11111/10000/10000/11110/10000/10000/11111',
  F: '11111/10000/10000/11110/10000/10000/10000',
  G: '01110/10001/10000/10111/10001/10001/01111',
  H: '10001/10001/10001/11111/10001/10001/10001',
  I: '01110/00100/00100/00100/00100/00100/01110',
  J: '00111/00010/00010/00010/00010/10010/01100',
  K: '10001/10010/10100/11000/10100/10010/10001',
  L: '10000/10000/10000/10000/10000/10000/11111',
  M: '10001/11011/10101/10101/10001/10001/10001',
  N: '10001/11001/10101/10011/10001/10001/10001',
  O: '01110/10001/10001/10001/10001/10001/01110',
  P: '11110/10001/10001/11110/10000/10000/10000',
  Q: '01110/10001/10001/10001/10101/10010/01101',
  R: '11110/10001/10001/11110/10100/10010/10001',
  S: '01111/10000/10000/01110/00001/00001/11110',
  T: '11111/00100/00100/00100/00100/00100/00100',
  U: '10001/10001/10001/10001/10001/10001/01110',
  V: '10001/10001/10001/10001/10001/01010/00100',
  W: '10001/10001/10001/10101/10101/10101/01010',
  X: '10001/10001/01010/00100/01010/10001/10001',
  Y: '10001/10001/01010/00100/00100/00100/00100',
  Z: '11111/00001/00010/00100/01000/10000/11111',
  '.': '00000/00000/00000/00000/00000/01100/01100',
  '%': '11001/11010/00010/00100/01000/01011/10011',
  ':': '00000/01100/01100/00000/01100/01100/00000',
  '-': '00000/00000/00000/11111/00000/00000/00000',
  '+': '00000/00100/00100/11111/00100/00100/00000',
  '=': '00000/00000/11111/00000/11111/00000/00000',
  '/': '00001/00001/00010/00100/01000/10000/10000',
  ' ': '00000/00000/00000/00000/00000/00000/00000',
};

export function textWidth(text: string, scale: number): number {
  return text.length === 0 ? 0 : text.length * 6 * scale - scale;
}
export const TEXT_HEIGHT = 7;

/** Draw text with the 5x7 font at integer scale. (x,y) is the top-left. */
export function drawText(f: Frame, x: number, y: number, text: string, scale: number, c: RGB3): void {
  let cx = x;
  for (const ch of text.toUpperCase()) {
    const rows = (G[ch] ?? G[' ']).split('/');
    for (let r = 0; r < 7; r++) {
      for (let k = 0; k < 5; k++) {
        if (rows[r][k] === '1') f.rect(cx + k * scale, y + r * scale, scale, scale, c);
      }
    }
    cx += 6 * scale;
  }
}

/** Draw text horizontally centred on cx. */
export function drawTextCentered(f: Frame, cx: number, y: number, text: string, scale: number, c: RGB3): void {
  drawText(f, cx - Math.floor(textWidth(text, scale) / 2), y, text, scale, c);
}

/** Integer label scale: 3 at 1080p/1200p, 6 at 2160p. */
export const labelScale = (h: number): number => Math.max(1, Math.floor(h / 360));

/** Equal-partition edge: floor(i*total/n). */
export const edge = (i: number, n: number, total: number): number => Math.floor((i * total) / n);
