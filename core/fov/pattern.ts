// SPDX-License-Identifier: GPL-3.0-only
// Layout of the two on-screen views of the fov-camera test, as plain integer rectangles (pure, no DOM).
// The canvas painter in core/tests/optics/fov-camera and the synthetic photo renderer both use these layouts,
// so what the tests prove is what the glasses show.
//
// Colours (exact sRGB 8-bit codes):
//   Measure view: background #000000, markers / edge ticks / labels #ffffff, reference grid #505050.
//   Board view:   background #ffffff, black squares #000000, caption text #000000.
import type { Pt } from './types';
import { MARKER_CELLS, markerCells } from './markers';

export interface Rect { x: number; y: number; w: number; h: number }

export const COLOURS = { white: '#ffffff', black: '#000000', grid: '#505050' } as const;
export const GRID_LEVEL = 0x50;

export interface Label { text: string; x: number; y: number; size: number; align: 'left' | 'center' }

export interface MeasureLayout {
  w: number; h: number;
  /** Marker cell size in device px (marker = 7 cells). */
  cell: number;
  markerPx: number;
  /** Marker ids: 0 TL, 1 TR, 2 BL, 3 BR, 4 centre. */
  markers: { id: number; rect: Rect }[];
  /** White rectangles (markers and edge ticks). */
  white: Rect[];
  /** Grey #505050 reference grid segments (1 px). */
  grey: Rect[];
  labels: Label[];
  /** Exact centre of the centre marker, in continuous screen px (equals w/2, h/2 when the parities allow). */
  centrePx: Pt;
  gridPitch: number;
}

/** Marker cell size: about `pct` percent of the shorter side per marker, forced to the parity that centres the centre marker exactly. */
export function markerCell(w: number, h: number, pct: number): number {
  const short = Math.min(w, h);
  let c = Math.max(2, Math.round((short * pct) / 100 / MARKER_CELLS));
  if ((c & 1) !== (w & 1)) c += 1;
  return c;
}

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Cut a thin axis-aligned rectangle by keep-out rectangles. */
function cutLine(r: Rect, keep: Rect[]): Rect[] {
  const horizontal = r.w >= r.h;
  let segs: [number, number][] = [horizontal ? [r.x, r.x + r.w] : [r.y, r.y + r.h]];
  for (const k of keep) {
    if (!intersects(r, k)) continue;
    const k0 = horizontal ? k.x : k.y, k1 = horizontal ? k.x + k.w : k.y + k.h;
    const next: [number, number][] = [];
    for (const [a, b] of segs) {
      if (k1 <= a || k0 >= b) { next.push([a, b]); continue; }
      if (k0 > a) next.push([a, k0]);
      if (k1 < b) next.push([k1, b]);
    }
    segs = next;
  }
  return segs.filter(([a, b]) => b > a).map(([a, b]) => (horizontal ? { x: a, y: r.y, w: b - a, h: r.h } : { x: r.x, y: a, w: r.w, h: b - a }));
}

export function layoutMeasure(w: number, h: number, markerPct = 6): MeasureLayout {
  const cell = markerCell(w, h, markerPct);
  const mp = cell * MARKER_CELLS;
  const cx = (w - mp) >> 1, cy = (h - mp) >> 1;
  const origins: [number, number][] = [[0, 0], [w - mp, 0], [0, h - mp], [w - mp, h - mp], [cx, cy]];
  const markers = origins.map(([x, y], id) => ({ id, rect: { x, y, w: mp, h: mp } }));
  const white: Rect[] = [];
  for (const m of markers) {
    const cells = markerCells(m.id);
    for (let r = 0; r < MARKER_CELLS; r++) {
      let c = 0;
      while (c < MARKER_CELLS) {
        if (!cells[r * MARKER_CELLS + c]) { c++; continue; }
        let e = c;
        while (e < MARKER_CELLS && cells[r * MARKER_CELLS + e]) e++;
        white.push({ x: m.rect.x + c * cell, y: m.rect.y + r * cell, w: (e - c) * cell, h: cell });
        c = e;
      }
    }
  }
  const keep: Rect[] = markers.map(({ rect }) => ({ x: rect.x - 2 * cell, y: rect.y - 2 * cell, w: rect.w + 4 * cell, h: rect.h + 4 * cell }));
  // Edge midpoint ticks: 2 cells long, 2 px (even size) or 3 px (odd size) thick, touching the screen edge.
  const tw = w % 2 === 0 ? 2 : 3, th = h % 2 === 0 ? 2 : 3;
  white.push({ x: (w - tw) >> 1, y: 0, w: tw, h: 2 * cell });
  white.push({ x: (w - tw) >> 1, y: h - 2 * cell, w: tw, h: 2 * cell });
  white.push({ x: 0, y: (h - th) >> 1, w: 2 * cell, h: th });
  white.push({ x: w - 2 * cell, y: (h - th) >> 1, w: 2 * cell, h: th });
  // Reference grid: 1 px lines every `pitch` px, centred on the middle pixel row/column; labelled ticks on top and left.
  const short = Math.min(w, h);
  const pitch = Math.max(20, Math.round(short / 80) * 10);
  const grey: Rect[] = [];
  const labels: Label[] = [];
  const size = Math.max(10, Math.round(cell * 1.5));
  const x0 = w >> 1, y0 = h >> 1;
  for (let x = x0 % pitch; x < w; x += pitch) {
    if (x < 1 || x > w - 2) continue;
    grey.push(...cutLine({ x, y: 0, w: 1, h }, keep));
    const tick: Rect = { x, y: 0, w: 1, h: cell };
    if (!keep.some((k) => intersects(tick, k))) white.push(tick);
    const lab: Rect = { x: x + 3, y: cell + 2, w: String(x).length * size, h: size };
    if (!keep.some((k) => intersects(lab, k))) labels.push({ text: String(x), x: x + 3, y: cell + 2, size, align: 'left' });
  }
  for (let y = y0 % pitch; y < h; y += pitch) {
    if (y < 1 || y > h - 2) continue;
    grey.push(...cutLine({ x: 0, y, w, h: 1 }, keep));
    const tick: Rect = { x: 0, y, w: cell, h: 1 };
    if (!keep.some((k) => intersects(tick, k))) white.push(tick);
    const lab: Rect = { x: cell + 3, y: y + 2, w: String(y).length * size, h: size };
    if (!keep.some((k) => intersects(lab, k))) labels.push({ text: String(y), x: cell + 3, y: y + 2, size, align: 'left' });
  }
  const info = `GGXR FOV camera markers   ${w} x ${h} px   marker ${mp} px (cell ${cell} px)`;
  labels.push({ text: info, x: w >> 1, y: cy + mp + 3 * cell, size, align: 'center' });
  return { w, h, cell, markerPx: mp, markers, white, grey, labels, centrePx: { x: cx + mp / 2, y: cy + mp / 2 }, gridPitch: pitch };
}

/** Bitmap of the measure view: 0 = black, 255 = white, GRID_LEVEL = grid (text is not rasterised). */
export function rasterMeasure(l: MeasureLayout): Uint8Array {
  const bm = new Uint8Array(l.w * l.h);
  const fill = (r: Rect, v: number): void => {
    for (let y = Math.max(0, r.y); y < Math.min(l.h, r.y + r.h); y++) bm.fill(v, y * l.w + Math.max(0, r.x), y * l.w + Math.min(l.w, r.x + r.w));
  };
  for (const r of l.grey) fill(r, GRID_LEVEL);
  for (const r of l.white) fill(r, 255);
  return bm;
}

export interface BoardLayout {
  w: number; h: number; cols: number; rows: number;
  squarePx: number; x0: number; y0: number;
  black: Rect[];
  captions: Label[];
}

/** Checkerboard of (cols+1) x (rows+1) squares, i.e. cols x rows inner corners; top-left square black. */
export function layoutBoard(w: number, h: number, cols: number, rows: number): BoardLayout {
  const nx = cols + 1, ny = rows + 1;
  const s = Math.max(4, Math.floor(Math.min((w * 0.92) / nx, (h * 0.86) / ny)));
  const x0 = (w - nx * s) >> 1, y0 = (h - ny * s) >> 1;
  const black: Rect[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if ((i + j) % 2 === 0) black.push({ x: x0 + i * s, y: y0 + j * s, w: s, h: s });
  const captions: Label[] = [];
  const mTop = y0, mBot = h - (y0 + ny * s);
  const size = (m: number): number => Math.max(10, Math.min(22, Math.floor(m * 0.45)));
  if (mTop >= 14) captions.push({ text: `GGXR camera calibration board: ${cols} x ${rows} inner corners (${nx} x ${ny} squares)`, x: w >> 1, y: Math.floor((mTop - size(mTop)) / 2), size: size(mTop), align: 'center' });
  if (mBot >= 14) captions.push({ text: `One square = ${s} x ${s} device px. Measure one square on the screen with a ruler (mm), keep the camera square-on.`, x: w >> 1, y: y0 + ny * s + Math.floor((mBot - size(mBot)) / 2), size: size(mBot), align: 'center' });
  return { w, h, cols, rows, squarePx: s, x0, y0, black, captions };
}

/** True when the board pixel (x, y) is black. */
export function boardIsBlack(l: BoardLayout, x: number, y: number): boolean {
  const i = Math.floor((x - l.x0) / l.squarePx), j = Math.floor((y - l.y0) / l.squarePx);
  if (i < 0 || j < 0 || i > l.cols || j > l.rows) return false;
  return (i + j) % 2 === 0;
}

/** Slice of CanvasRenderingContext2D used to paint (a real context and the test FrameBuffer both satisfy it). */
export interface PaintTarget {
  fillStyle: string | CanvasGradient | CanvasPattern;
  imageSmoothingEnabled: boolean;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
}

export function paintMeasure(g: PaintTarget, l: MeasureLayout): void {
  g.imageSmoothingEnabled = false;
  g.fillStyle = COLOURS.black;
  g.fillRect(0, 0, l.w, l.h);
  g.fillStyle = COLOURS.grid;
  for (const r of l.grey) g.fillRect(r.x, r.y, r.w, r.h);
  g.fillStyle = COLOURS.white;
  for (const r of l.white) g.fillRect(r.x, r.y, r.w, r.h);
  g.textBaseline = 'top';
  for (const t of l.labels) {
    g.font = `${t.size}px sans-serif`;
    g.textAlign = t.align === 'center' ? 'center' : 'left';
    g.fillText(t.text, t.x, t.y);
  }
}

export function paintBoard(g: PaintTarget, l: BoardLayout): void {
  g.imageSmoothingEnabled = false;
  g.fillStyle = COLOURS.white;
  g.fillRect(0, 0, l.w, l.h);
  g.fillStyle = COLOURS.black;
  for (const r of l.black) g.fillRect(r.x, r.y, r.w, r.h);
  g.textBaseline = 'top';
  for (const t of l.captions) {
    g.font = `${t.size}px sans-serif`;
    g.textAlign = t.align === 'center' ? 'center' : 'left';
    g.fillText(t.text, t.x, t.y);
  }
}
