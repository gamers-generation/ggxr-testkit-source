// SPDX-License-Identifier: GPL-3.0-only
import { clamp, grey, type Rect, type Target } from '../common';

/** Greyscale bar codes: round(255 * i / 10), i = 0..10 (0,26,51,77,102,128,153,179,204,230,255). */
export const BAR_CODES: number[] = Array.from({ length: 11 }, (_, i) => Math.round((255 * i) / 10));

export const BG = '#000000';
export const WHITE = '#ffffff';
export const TICK_OFF = '#333333';
export const HINT = '#808080';

export interface Layout {
  bars: { rect: Rect; code: number }[];
  patch: Rect;
  ticks: Rect[];
  labelY: number; labelPx: number;
  sampleX: number; sampleY: number; samplePx: number;
  hintY: number; hintPx: number;
}

/** All coordinates integer device px. N = highest dimming level (levels 0..N). */
export function layout(W: number, H: number, N: number): Layout {
  const x0 = Math.round(W * 0.1);
  const BW = W - 2 * x0;
  const by = Math.round(H * 0.3), bh = Math.round(H * 0.25);
  const bars = BAR_CODES.map((code, i) => {
    const xa = x0 + Math.floor((i * BW) / 11), xb = x0 + Math.floor(((i + 1) * BW) / 11);
    return { rect: { x: xa, y: by, w: xb - xa, h: bh }, code };
  });
  const patch: Rect = { x: x0, y: Math.round(H * 0.62), w: Math.round(W * 0.2), h: Math.round(H * 0.2) };
  const ts = Math.max(2, Math.round(H * 0.025));
  const count = N + 1;
  const total = count * ts + (count - 1) * ts;
  const tx = Math.round((W - total) / 2);
  const ty = Math.round(H * 0.22);
  const ticks: Rect[] = Array.from({ length: count }, (_, i) => ({ x: tx + i * 2 * ts, y: ty, w: ts, h: ts }));
  return {
    bars, patch, ticks,
    labelY: Math.round(H * 0.12), labelPx: Math.max(8, Math.round(H * 0.08)),
    sampleX: patch.x + patch.w + Math.round(W * 0.03), sampleY: patch.y + Math.round(patch.h / 2),
    samplePx: Math.max(8, Math.round(H * 0.05)),
    hintY: Math.round(H * 0.92), hintPx: Math.max(8, Math.round(H * 0.03)),
  };
}

export const SAMPLE_TEXT = 'GGXR  0123456789  The quick brown fox';
export const labelText = (level: number, N: number): string => `Dimming level ${level} / ${N}`;
export const clampLevel = (level: number, N: number): number => clamp(Math.round(level), 0, N);

export function renderDimming(g: Target, W: number, H: number, level: number, N: number): void {
  const L = layout(W, H, N);
  g.imageSmoothingEnabled = false;
  g.fillStyle = BG;
  g.fillRect(0, 0, W, H);
  for (const b of L.bars) {
    g.fillStyle = grey(b.code);
    g.fillRect(b.rect.x, b.rect.y, b.rect.w, b.rect.h);
  }
  g.fillStyle = WHITE;
  g.fillRect(L.patch.x, L.patch.y, L.patch.w, L.patch.h);
  L.ticks.forEach((t, i) => {
    g.fillStyle = i === level ? WHITE : TICK_OFF;
    g.fillRect(t.x, t.y, t.w, t.h);
  });
  g.textBaseline = 'middle';
  g.fillStyle = WHITE;
  g.textAlign = 'center';
  g.font = `bold ${L.labelPx}px sans-serif`;
  g.fillText(labelText(level, N), Math.round(W / 2), L.labelY);
  g.textAlign = 'left';
  g.font = `${L.samplePx}px sans-serif`;
  g.fillText(SAMPLE_TEXT, L.sampleX, L.sampleY);
  g.fillStyle = HINT;
  g.textAlign = 'center';
  g.font = `${L.hintPx}px sans-serif`;
  g.fillText('Change the glasses’ dimming, then press Right / swipe left for the next step', Math.round(W / 2), L.hintY);
}
