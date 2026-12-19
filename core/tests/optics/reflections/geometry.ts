// SPDX-License-Identifier: GPL-3.0-only
import { clamp, fillEllipse, grey, strokeEllipse, type Rect, type Target } from '../common';

export const SHAPES = ['box', 'ring', 'dots', 'text', 'godrays'] as const;
export type Shape = (typeof SHAPES)[number];
export const POSITIONS = ['centre', 'edge', 'corner'] as const;
export type Pos = (typeof POSITIONS)[number] | 'custom';

export interface RState {
  shape: Shape;
  size: number;      // percent of min(width,height)
  pos: Pos;
  level: number;     // 0..255 grey code of the shape
  cx?: number;       // custom centre (device px), used when pos === 'custom'
  cy?: number;
}

export const TEXT = 'REFLECTION';

/** Shape size S in device px = max(4, round(min(w,h) * size / 100)). */
export function sizePx(w: number, h: number, size: number): number {
  return Math.max(4, Math.round((Math.min(w, h) * size) / 100));
}

/** Font px for the text shape. */
export const textFontPx = (S: number): number => Math.max(8, Math.round(S / 2));

/**
 * Bounding rect(s) in device px.
 *  box/ring/dots: S x S.  text: (7*font) x font (approximate width, text is not pixel-exact).
 *  godrays: full-width bars of height H = max(2, round(S/5)).
 * Placement: centre = screen centre; edge = flush against the right edge, vertically centred
 * (godrays: bars flush top AND bottom); corner = flush top-right (godrays: top bar only);
 * custom = centred on (cx,cy), clamped on screen (godrays: bar centred on cy).
 */
export function shapeBounds(st: RState, w: number, h: number): Rect[] {
  const S = Math.min(sizePx(w, h, st.size), Math.max(w, h));
  if (st.shape === 'godrays') {
    const H = Math.min(h, Math.max(2, Math.round(S / 5)));
    if (st.pos === 'custom') {
      const y = clamp(Math.round((st.cy ?? h / 2) - H / 2), 0, h - H);
      return [{ x: 0, y, w, h: H }];
    }
    if (st.pos === 'centre') return [{ x: 0, y: Math.round((h - H) / 2), w, h: H }];
    if (st.pos === 'edge') return [{ x: 0, y: 0, w, h: H }, { x: 0, y: h - H, w, h: H }];
    return [{ x: 0, y: 0, w, h: H }];
  }
  let bw = Math.min(S, w), bh = Math.min(S, h);
  if (st.shape === 'text') {
    bh = Math.min(textFontPx(S), h);
    bw = Math.min(Math.round(textFontPx(S) * 7), w);
  }
  let x: number, y: number;
  if (st.pos === 'custom') {
    x = clamp(Math.round((st.cx ?? w / 2) - bw / 2), 0, w - bw);
    y = clamp(Math.round((st.cy ?? h / 2) - bh / 2), 0, h - bh);
  } else if (st.pos === 'centre') {
    x = Math.round((w - bw) / 2); y = Math.round((h - bh) / 2);
  } else if (st.pos === 'edge') {
    x = w - bw; y = Math.round((h - bh) / 2);
  } else {
    x = w - bw; y = 0;
  }
  return [{ x, y, w: bw, h: bh }];
}

/** Dot geometry for the 3x3 cluster inside bounds b: diameter d, top-left of each dot. */
export function dotCluster(b: Rect): { d: number; dots: { x: number; y: number }[] } {
  const d = Math.max(2, Math.round(Math.min(b.w, b.h) / 8));
  const dots: { x: number; y: number }[] = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
    dots.push({ x: b.x + Math.round((i * (b.w - d)) / 2), y: b.y + Math.round((j * (b.h - d)) / 2) });
  }
  return { d, dots };
}

/** Ring stroke thickness for a ring of outer diameter S. */
export const ringThickness = (S: number): number => Math.max(2, Math.round(S / 10));

/** Paint: pure black (#000000) background and the shape in grey(level). */
export function renderReflections(g: Target, w: number, h: number, st: RState): void {
  g.imageSmoothingEnabled = false;
  g.fillStyle = '#000000';
  g.fillRect(0, 0, w, h);
  g.fillStyle = grey(st.level);
  const bounds = shapeBounds(st, w, h);
  const b = bounds[0];
  switch (st.shape) {
    case 'box': g.fillRect(b.x, b.y, b.w, b.h); break;
    case 'godrays': for (const r of bounds) g.fillRect(r.x, r.y, r.w, r.h); break;
    case 'ring': {
      const r = Math.min(b.w, b.h) / 2;
      strokeEllipse(g, b.x + b.w / 2, b.y + b.h / 2, r, r, ringThickness(Math.min(b.w, b.h)));
      break;
    }
    case 'dots': {
      const { d, dots } = dotCluster(b);
      for (const p of dots) fillEllipse(g, p.x + d / 2, p.y + d / 2, d / 2, d / 2);
      break;
    }
    case 'text':
      g.font = `bold ${b.h}px sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(TEXT, b.x + b.w / 2, b.y + b.h / 2);
      break;
  }
}

export const nextShape = (s: Shape, d: 1 | -1): Shape => SHAPES[(SHAPES.indexOf(s) + d + SHAPES.length) % SHAPES.length];
