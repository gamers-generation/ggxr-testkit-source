// SPDX-License-Identifier: GPL-3.0-only
import { strokeEllipse, type Rect, type Target } from '../common';

export type Mode = 'full' | 'half';
export const MODES: Mode[] = ['full', 'half'];
export type Eye = 'L' | 'R';

export const BG = '#000000';
export const WHITE = '#ffffff';
export const FRAME = '#808080';
export const EYE_COLOR: Record<Eye, string> = { L: '#ff8000', R: '#00a0ff' };
export const LAYERS = 5;

export interface SbsState {
  mode: Mode;
  disparity: number; // px of disparity per layer step (layers are -2d,-d,0,+d,+2d)
  swap: boolean;     // true: the left half shows the R image and vice versa
}

/**
 * Halves: ew = floor(W/2). Left half = x in [0, ew); right half = x in [W-ew, W).
 * For odd W the centre column x = ew is a seam that belongs to neither half and stays #000000.
 */
export function halves(W: number): { ew: number; left: Rect; right: Rect; seam: Rect | null } {
  return { ew: Math.floor(W / 2), left: { x: 0, y: 0, w: Math.floor(W / 2), h: 0 }, right: { x: W - Math.floor(W / 2), y: 0, w: Math.floor(W / 2), h: 0 }, seam: W % 2 ? { x: Math.floor(W / 2), y: 0, w: 1, h: 0 } : null };
}

/** Horizontal scale of content inside a half: full = 1, half = 0.5 (the frame is squeezed 2:1). */
export const xScale = (mode: Mode): number => (mode === 'half' ? 0.5 : 1);

/** Disparity in stored frame px of layer k (0..4): (k-2) * step. d = xR - xL (>0 behind screen, <0 in front). */
export const layerDisparity = (k: number, step: number): number => (k - 2) * step;

export interface EyeLayout {
  letter: { x: number; y: number; w: number; h: number; tx: number; ty: number };
  cross: { cx: number; cy: number; ax: number; ay: number; tx: number; ty: number };
  circle: { cx: number; cy: number; rx: number; ry: number; t: number };
  layerSize: { w: number; h: number; y: number };
  /** Layer base x (relative to the half's left edge) for zero disparity, per layer. */
  layerBase: number[];
  labelY: number; labelPx: number; captionY: number; captionPx: number;
}

/** Layout in coordinates relative to the half's top-left. ew = half width in device px. */
export function eyeLayout(ew: number, H: number, mode: Mode): EyeLayout {
  const sx = xScale(mode);
  const lh = Math.round(H * 0.24);
  const lw = Math.max(2, Math.round(lh * 0.6 * sx));
  const ty = Math.max(2, Math.round(lh / 6));
  const tx = Math.max(1, Math.round(ty * sx));
  const line = Math.max(1, Math.round(H / 360));
  const lineX = Math.max(1, Math.round(line * sx));
  const A = Math.round(H * 0.07);
  const R = Math.round(H * 0.1);
  const s = Math.round(Math.min(ew * 0.12, H * 0.2));
  const sw = Math.max(1, Math.round(s * sx));
  const base: number[] = [];
  for (let k = 0; k < LAYERS; k++) base.push(Math.floor((ew * (2 * k + 1)) / (2 * LAYERS)) - Math.floor(sw / 2));
  return {
    letter: { x: Math.round((ew - lw) / 2), y: Math.round(H * 0.06), w: lw, h: lh, tx, ty },
    cross: { cx: Math.floor(ew / 2), cy: Math.round(H * 0.45), ax: Math.max(1, Math.round(A * sx)), ay: A, tx: lineX, ty: line },
    circle: { cx: Math.floor(ew / 2), cy: Math.round(H * 0.45), rx: Math.max(2, Math.round(R * sx)), ry: R, t: line },
    layerSize: { w: sw, h: s, y: Math.round(H * 0.62) },
    layerBase: base,
    labelY: Math.round(H * 0.62) + s + Math.round(H * 0.04), labelPx: Math.max(8, Math.round(H * 0.025)),
    captionY: Math.round(H * 0.94), captionPx: Math.max(8, Math.round(H * 0.025)),
  };
}

/** Block-letter rectangles for 'L' or 'R' inside (x,y,w,h); tx = vertical-stroke width, ty = horizontal-stroke height. */
export function glyphRects(letter: Eye, x: number, y: number, w: number, h: number, tx: number, ty: number): Rect[] {
  if (letter === 'L') return [{ x, y, w: tx, h }, { x, y: y + h - ty, w, h: ty }];
  const midY = y + Math.floor(h * 0.5) - Math.floor(ty / 2);
  const out: Rect[] = [
    { x, y, w: tx, h },                      // stem
    { x, y, w, h: ty },                      // top bar
    { x, y: midY, w, h: ty },                // middle bar
    { x: x + w - tx, y, w: tx, h: midY + ty - y }, // bowl, right side
  ];
  const ya = midY + ty, span = y + h - ya, bands = 8;
  for (let i = 0; i < bands; i++) {
    const a = ya + Math.floor((i * span) / bands), b = ya + Math.floor(((i + 1) * span) / bands);
    const lx = x + Math.round(((w - tx) * (0.35 + (0.65 * i) / (bands - 1)))) ;
    if (b > a) out.push({ x: Math.min(lx, x + w - tx), y: a, w: tx, h: b - a });
  }
  return out;
}

/** x of layer k's square (relative to the half's left edge) in the given eye image: xL = base - floor(d/2), xR = xL + d. */
export function layerX(eye: Eye, k: number, step: number, base: number): number {
  const d = layerDisparity(k, step);
  const xl = base - Math.floor(d / 2);
  return eye === 'L' ? xl : xl + d;
}

/** Short label, e.g. "-12 front", "0 screen", "+12 behind" (disparity in stored frame px). */
export const disparityLabel = (d: number): string =>
  d === 0 ? '0 screen' : d > 0 ? `+${d} behind` : `${d} front`;

/** Conservative text-width estimate (sans-serif ~0.6 em per char) used for layout and the clearance test. */
export const estTextWidth = (text: string, px: number): number => Math.ceil(text.length * 0.6 * px);

/** Label box (relative to the half's left edge). Odd layers go on a second row so neighbours never touch. */
export function labelBox(L: EyeLayout, k: number, step: number): Rect {
  const text = disparityLabel(layerDisparity(k, step));
  const w = estTextWidth(text, L.labelPx);
  const cx = L.layerBase[k] + Math.floor(L.layerSize.w / 2);
  const rowH = Math.round(L.labelPx * 1.3);
  const cy = L.labelY + (k % 2) * rowH;
  return { x: cx - Math.floor(w / 2), y: cy - Math.floor(L.labelPx / 2), w, h: L.labelPx };
}

export const captionText = (mode: Mode, eye: Eye, x0: number, x1: number, W: number, H: number): string =>
  `${mode === 'full' ? 'FULL' : 'HALF'} SBS ${W}x${H}  ${eye} eye image x=${x0}..${x1}`;

export function renderSbs(g: Target, W: number, H: number, st: SbsState): void {
  g.imageSmoothingEnabled = false;
  g.fillStyle = BG;
  g.fillRect(0, 0, W, H);
  const hv = halves(W);
  const sides: { eye: Eye; off: number }[] = [
    { eye: st.swap ? 'R' : 'L', off: 0 },
    { eye: st.swap ? 'L' : 'R', off: hv.right.x },
  ];
  const ew = hv.ew;
  const L = eyeLayout(ew, H, st.mode);
  for (const { eye, off } of sides) {
    // every rect is clipped to its own half so nothing leaks across the seam
    const box = (x: number, y: number, w: number, h: number): void => {
      const x0 = Math.max(off, off + x), x1 = Math.min(off + ew, off + x + w);
      const y0 = Math.max(0, y), y1 = Math.min(H, y + h);
      if (x1 > x0 && y1 > y0) g.fillRect(x0, y0, x1 - x0, y1 - y0);
    };
    // half outline, 1 device px
    g.fillStyle = FRAME;
    box(0, 0, ew, 1); box(0, H - 1, ew, 1); box(0, 0, 1, H); box(ew - 1, 0, 1, H);
    // eye ID letter
    g.fillStyle = EYE_COLOR[eye];
    const l = L.letter;
    for (const r of glyphRects(eye, l.x, l.y, l.w, l.h, l.tx, l.ty)) box(r.x, r.y, r.w, r.h);
    // reference circle (an ellipse in half mode: it is round after the 2:1 un-squeeze)
    g.fillStyle = FRAME;
    const c = L.circle;
    const ring = {
      fillRect: (x: number, y: number, w: number, h: number) => box(x, y, w, h),
    };
    strokeEllipse({ ...proxyTarget(g), fillRect: ring.fillRect }, c.cx, c.cy, c.rx, c.ry, c.t);
    // convergence cross (zero disparity)
    g.fillStyle = WHITE;
    const x = L.cross;
    box(x.cx - x.ax, x.cy - Math.floor(x.ty / 2), 2 * x.ax, x.ty);
    box(x.cx - Math.floor(x.tx / 2), x.cy - x.ay, x.tx, 2 * x.ay);
    // depth layers
    for (let k = 0; k < LAYERS; k++) {
      g.fillStyle = WHITE;
      box(layerX(eye, k, st.disparity, L.layerBase[k]), L.layerSize.y, L.layerSize.w, L.layerSize.h);
    }
    // text (labels are not squeezed in half mode)
    g.fillStyle = WHITE;
    g.textBaseline = 'middle';
    g.textAlign = 'center';
    g.font = `${L.labelPx}px sans-serif`;
    for (let k = 0; k < LAYERS; k++) {
      const lb = labelBox(L, k, st.disparity);
      g.fillText(disparityLabel(layerDisparity(k, st.disparity)), off + lb.x + Math.floor(lb.w / 2), lb.y + Math.floor(lb.h / 2));
    }
    g.fillStyle = FRAME;
    g.font = `${L.captionPx}px sans-serif`;
    g.fillText(captionText(st.mode, eye, off, off + ew - 1, W, H), off + Math.floor(ew / 2), L.captionY);
  }
}

/** Target facade whose fillRect is replaced by the caller. */
function proxyTarget(g: Target): Target {
  return {
    get fillStyle() { return g.fillStyle; }, set fillStyle(v) { g.fillStyle = v; },
    get imageSmoothingEnabled() { return g.imageSmoothingEnabled; }, set imageSmoothingEnabled(v) { g.imageSmoothingEnabled = v; },
    get font() { return g.font; }, set font(v) { g.font = v; },
    get textAlign() { return g.textAlign; }, set textAlign(v) { g.textAlign = v; },
    get textBaseline() { return g.textBaseline; }, set textBaseline(v) { g.textBaseline = v; },
    fillRect: (x, y, w, h) => g.fillRect(x, y, w, h),
    fillText: (t, x, y) => g.fillText(t, x, y),
  };
}
