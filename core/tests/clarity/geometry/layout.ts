// SPDX-License-Identifier: GPL-3.0-only
import { SANS, circle1, outline, rect, text, type Op } from '../_shared/ops';

export const BG = '#000000';
export const MINOR = '#404040';
export const MAJOR = '#808080';
export const AXIS = '#ffffff';
export const CIRCLE = '#ffff00';
export const SQUARE = '#00ff00';
export const EDGE = { top: '#ff0000', bottom: '#00ff00', left: '#0000ff', right: '#ffffff' } as const;
export const OVERSCAN: { pct: number; color: string; label: string }[] = [
  { pct: 0, color: '#ffffff', label: '0% (screen edge)' },
  { pct: 1, color: '#ff8000', label: '1% overscan' },
  { pct: 2, color: '#00ffff', label: '2% overscan' },
  { pct: 5, color: '#ff00ff', label: '5% overscan' },
];

/** Per-side inset in px of an overscan marker: total overscan pct spread over both sides. */
export const overscanInset = (dim: number, pct: number): number => Math.round((dim * pct) / 200);

export interface GeometryInfo { cx: number; cy: number; cell: number; bigR: number; smallR: number; smallCentres: [number, number][] }

export function geometryInfo(w: number, h: number, cellPx: number): GeometryInfo {
  const cell = Math.max(4, Math.round(cellPx));
  const cx = Math.floor(w / 2), cy = Math.floor(h / 2);
  const bigR = Math.round(h * 0.4);
  const smallR = Math.round(h * 0.1);
  const dx = Math.round(w * 0.36), dy = Math.round(h * 0.3);
  return { cx, cy, cell, bigR, smallR, smallCentres: [[cx - dx, cy - dy], [cx + dx, cy - dy], [cx - dx, cy + dy], [cx + dx, cy + dy]] };
}

export function layoutGeometry(w: number, h: number, cellPx: number): { ops: Op[]; hud: string } {
  const gi = geometryInfo(w, h, cellPx);
  const { cx, cy, cell } = gi;
  const ops: Op[] = [rect(0, 0, w, h, BG)];

  // Grid: 1 px lines centred on the screen, every `cell` px; every 5th line is brighter.
  const vLines: number[] = [], hLines: number[] = [];
  for (let x = cx % cell; x < w; x += cell) vLines.push(x);
  for (let y = cy % cell; y < h; y += cell) hLines.push(y);
  const isMajor = (v: number, c: number) => Math.round((v - c) / cell) % 5 === 0;
  for (const x of vLines) if (x !== cx && !isMajor(x, cx)) ops.push(rect(x, 0, 1, h, MINOR));
  for (const y of hLines) if (y !== cy && !isMajor(y, cy)) ops.push(rect(0, y, w, 1, MINOR));
  for (const x of vLines) if (x !== cx && isMajor(x, cx)) ops.push(rect(x, 0, 1, h, MAJOR));
  for (const y of hLines) if (y !== cy && isMajor(y, cy)) ops.push(rect(0, y, w, 1, MAJOR));
  ops.push(rect(cx, 0, 1, h, AXIS), rect(0, cy, w, 1, AXIS));

  // True circles in device px (aspect ratio check) plus the inscribed square.
  ops.push(...circle1(cx + 0.5, cy + 0.5, gi.bigR, CIRCLE));
  ops.push(...circle1(cx + 0.5, cy + 0.5, 2 * cell, CIRCLE));
  ops.push(...outline(cx - gi.bigR, cy - gi.bigR, 2 * gi.bigR + 1, 2 * gi.bigR + 1, SQUARE));
  for (const [sx, sy] of gi.smallCentres) {
    ops.push(...circle1(sx + 0.5, sy + 0.5, gi.smallR, CIRCLE));
    ops.push(...outline(sx - gi.smallR, sy - gi.smallR, 2 * gi.smallR + 1, 2 * gi.smallR + 1, SQUARE));
  }

  // Overscan markers (1 px outlines) with labels on black plates.
  OVERSCAN.forEach((o, i) => {
    const ix = overscanInset(w, o.pct), iy = overscanInset(h, o.pct);
    if (o.pct > 0) ops.push(...outline(ix, iy, w - 2 * ix, h - 2 * iy, o.color));
    const ly = cy - 150 + i * 20;
    ops.push(rect(ix + 5, ly - 13, 136, 18, BG));
    ops.push(text(o.label, ix + 8, ly, 13, o.color, SANS));
  });
  ops.push(rect(cx - 150, cy + 190, 300, 22, BG));
  ops.push(text(`Grid ${cell} px  |  circles must be round`, cx, cy + 206, 14, '#ffffff', SANS, 'center'));

  // Edge markers on the very edge pixels (drawn last).
  ops.push(rect(0, 0, w, 1, EDGE.top), rect(0, h - 1, w, 1, EDGE.bottom));
  ops.push(rect(0, 1, 1, h - 2, EDGE.left), rect(w - 1, 1, 1, h - 2, EDGE.right));

  return { ops, hud: `Geometry ${w}x${h}, grid ${cell} px, big circle r=${gi.bigR}` };
}
