// SPDX-License-Identifier: GPL-3.0-only
import { outline, rect, text, SANS, type Op } from '../_shared/ops';

export const ZONE_NAMES = ['TOP-LEFT', 'TOP', 'TOP-RIGHT', 'LEFT', 'CENTRE', 'RIGHT', 'BOTTOM-LEFT', 'BOTTOM', 'BOTTOM-RIGHT'] as const;

export interface Zone {
  name: string; col: number; row: number;
  /** Zone frame (cell W/3 x H/3 minus the inset). */
  x: number; y: number; w: number; h: number;
  /** Origin of the fixed-size, pixel-true content cluster, pushed toward the real corner / edge / centre. */
  ox: number; oy: number;
}

/** Content cluster size in device px (never scaled, so it stays pixel-true). */
export const CLUSTER_W = 344;
export const CLUSTER_H = 160;

/** Inset in device px for a percentage of the shorter screen side. */
export const insetPx = (w: number, h: number, pct: number): number =>
  Math.max(0, Math.round((Math.max(0, pct) / 100) * Math.min(w, h)));

/**
 * The 3x3 zones divide the real screen: each frame is (W/3 - inset) x (H/3 - inset); outer frames touch the inset
 * line, middle ones are centred. Content sits at the outer side of outer zones (toward the real corner/edge).
 */
export function zones(w: number, h: number, insetPct: number): Zone[] {
  const inset = insetPx(w, h, insetPct);
  const bw = Math.max(CLUSTER_W, Math.floor(w / 3) - inset);
  const bh = Math.max(CLUSTER_H, Math.floor(h / 3) - inset);
  const xs = [inset, Math.floor((w - bw) / 2), w - inset - bw];
  const ys = [inset, Math.floor((h - bh) / 2), h - inset - bh];
  const out: Zone[] = [];
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
    const x = xs[col], y = ys[row];
    const ox = col === 0 ? x : col === 2 ? x + bw - CLUSTER_W : x + Math.floor((bw - CLUSTER_W) / 2);
    const oy = row === 0 ? y : row === 2 ? y + bh - CLUSTER_H : y + Math.floor((bh - CLUSTER_H) / 2);
    out.push({ name: ZONE_NAMES[row * 3 + col], col, row, x, y, w: bw, h: bh, ox, oy });
  }
  return out;
}

/** Line-pair block as one exact tile: bars of k px alternate fg/bg, 3 pairs. */
function lineBlock(x: number, y: number, k: number, vertical: boolean, len: number, fg: string, bg: string): Op {
  const px: string[] = [];
  for (let i = 0; i < 2 * k; i++) px.push(i < k ? fg : bg);
  return vertical
    ? { k: 'tile', x, y, w: 6 * k, h: len, tw: 2 * k, th: 1, px }
    : { k: 'tile', x, y, w: len, h: 6 * k, tw: 1, th: 2 * k, px };
}

export const H_BLOCK_X = [4, 88, 172] as const;
export const V_BLOCK_X = [270, 288, 312] as const;
export const LINE_PAIR_PX = [1, 2, 3] as const;
export const TEXT_SIZES = [9, 12, 16] as const;

/** Identical content for one zone (cluster relative to ox,oy). */
export function zoneContent(z: Zone, fg: string, bg: string): Op[] {
  const ops: Op[] = [];
  const { ox, oy } = z;
  ops.push(rect(z.x, z.y, z.w, z.h, bg), ...outline(z.x, z.y, z.w, z.h, '#808080'));
  ops.push(text(z.name, ox + 4, oy + 15, 12, fg, SANS, 'left', 'bold'));
  LINE_PAIR_PX.forEach((k, i) => {
    ops.push(lineBlock(ox + H_BLOCK_X[i], oy + 24, k, false, 72, fg, bg));
    ops.push(lineBlock(ox + V_BLOCK_X[i], oy + 24, k, true, 48, fg, bg));
  });
  ops.push(text('H pairs 1 / 2 / 3 px', ox + 4, oy + 60, 10, fg, SANS));
  ops.push(text('V pairs 1/2/3', ox + 270, oy + 86, 10, fg, SANS));
  TEXT_SIZES.forEach((s, i) => {
    ops.push(text(`${s}px  Edge sharpness 0123456789`, ox + 4, oy + [110, 128, 152][i], s, fg, SANS));
  });
  ops.push({ k: 'star', cx: ox + CLUSTER_W - 50, cy: oy + 70, r: 40, spokes: 24, fg, bg, hub: 2 });
  return ops;
}

export function layoutSharpness(w: number, h: number, insetPct: number, dark: boolean): { ops: Op[]; hud: string } {
  const fg = dark ? '#ffffff' : '#000000', bg = dark ? '#000000' : '#ffffff';
  const ops: Op[] = [rect(0, 0, w, h, bg)];
  for (const z of zones(w, h, insetPct)) ops.push(...zoneContent(z, fg, bg));
  return { ops, hud: `Edge sharpness 3x3, inset ${insetPct}% (${insetPx(w, h, insetPct)} px), ${dark ? 'dark' : 'light'}` };
}
