// SPDX-License-Identifier: GPL-3.0-only
// Pure logic for the dead-pixel hunt: field render, rings, loupe, mark storage. Device pixels only.
import { Frame, type RGB3 } from '../_shared/frame';

export interface Pt { x: number; y: number }

export const ZOOMS = [4, 8, 16] as const;
/** Source cells across the loupe for each zoom (odd, so the centre cell is the pointer pixel). */
export const LOUPE_CELLS: Record<number, number> = { 4: 41, 8: 21, 16: 11 };
export const LOUPE_BORDER = 2;
export const RING_RADIUS = 8;
export const OUTSIDE: RGB3 = [32, 32, 32];

export const loupeSize = (zoom: number): number => LOUPE_CELLS[zoom] * zoom + 2 * LOUPE_BORDER;

/** Ring colour that contrasts with the field: black on bright fields, white on dark ones. */
export function ringColor(bg: RGB3): RGB3 {
  const lum = 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2];
  return lum > 100 ? [0, 0, 0] : [255, 255, 255];
}

/** Ring pixels: all (x,y) with round(distance to the marked pixel) == RING_RADIUS (1 px wide, centre left clear). */
export function onRing(m: Pt, x: number, y: number): boolean {
  const dx = x - m.x, dy = y - m.y;
  if (Math.abs(dx) > RING_RADIUS + 1 || Math.abs(dy) > RING_RADIUS + 1) return false;
  return Math.round(Math.sqrt(dx * dx + dy * dy)) === RING_RADIUS;
}

/** Colour of device pixel (x,y) of the field including mark rings. */
export function pixelOf(rgb: RGB3, marks: readonly Pt[], x: number, y: number): RGB3 {
  for (const m of marks) if (onRing(m, x, y)) return ringColor(rgb);
  return rgb;
}

export function renderField(w: number, h: number, rgb: RGB3, marks: readonly Pt[]): Uint8ClampedArray {
  const f = new Frame(w, h);
  f.fill(rgb);
  const rc = ringColor(rgb);
  for (const m of marks) {
    for (let dy = -RING_RADIUS - 1; dy <= RING_RADIUS + 1; dy++) {
      for (let dx = -RING_RADIUS - 1; dx <= RING_RADIUS + 1; dx++) {
        if (onRing(m, m.x + dx, m.y + dy)) f.px(m.x + dx, m.y + dy, rc);
      }
    }
  }
  return f.data;
}

/**
 * Nearest-neighbour loupe centred on device pixel (cx,cy): LOUPE_CELLS[zoom]^2 source pixels, each
 * drawn as an exact zoom x zoom block, inside a 2 px border (outer 1 px black, inner 1 px white).
 * The centre cell is outlined by a 1 px line just outside it, in the inverse of its colour.
 * Cells outside the screen are OUTSIDE (32,32,32). Returns RGBA, size loupeSize(zoom) square.
 */
export function renderLoupe(sample: (x: number, y: number) => RGB3 | null, cx: number, cy: number, zoom: number): { size: number; data: Uint8ClampedArray } {
  const n = LOUPE_CELLS[zoom];
  const size = loupeSize(zoom);
  const f = new Frame(size, size);
  f.fill([0, 0, 0]);
  f.rect(1, 1, size - 2, size - 2, [255, 255, 255]);
  const half = (n - 1) / 2;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const c = sample(cx - half + i, cy - half + j) ?? OUTSIDE;
      f.rect(LOUPE_BORDER + i * zoom, LOUPE_BORDER + j * zoom, zoom, zoom, c);
    }
  }
  const mid = sample(cx, cy) ?? OUTSIDE;
  const inv: RGB3 = [255 - mid[0], 255 - mid[1], 255 - mid[2]];
  const o = LOUPE_BORDER + half * zoom;
  f.outline(o - 1, o - 1, zoom + 2, zoom + 2, inv);
  return { size, data: f.data };
}

/** Loupe top-left: 24 device px right/below the pointer, flipped to stay on screen. */
export function loupePlacement(W: number, H: number, p: Pt, size: number): Pt {
  const off = 24;
  let x = p.x + off, y = p.y + off;
  if (x + size > W) x = p.x - off - size;
  if (y + size > H) y = p.y - off - size;
  return { x: Math.max(0, x), y: Math.max(0, y) };
}

// ---- marks ----

export const storageKey = (productCode: string | undefined, w: number, h: number): string =>
  `ggxr.deadpixels.${productCode ?? 'unknown'}.${w}x${h}`;

export interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void }

export function loadMarks(st: StorageLike | undefined, key: string): Pt[] {
  try {
    const raw = st?.getItem(key);
    if (!raw) return [];
    const a = JSON.parse(raw);
    if (!Array.isArray(a)) return [];
    return a.filter((p) => p && Number.isInteger(p.x) && Number.isInteger(p.y)).map((p) => ({ x: p.x, y: p.y }));
  } catch { return []; }
}

export function saveMarks(st: StorageLike | undefined, key: string, marks: readonly Pt[]): void {
  try { st?.setItem(key, JSON.stringify(marks)); } catch { /* storage full or blocked */ }
}

/** Toggle: marking an already marked pixel removes the mark. */
export function toggleMark(marks: readonly Pt[], p: Pt): Pt[] {
  const i = marks.findIndex((m) => m.x === p.x && m.y === p.y);
  return i >= 0 ? marks.filter((_, k) => k !== i) : [...marks, { x: p.x, y: p.y }];
}

export function exportJson(productCode: string | undefined, w: number, h: number, marks: readonly Pt[]): string {
  return JSON.stringify({ product: productCode ?? 'unknown', resolution: { width: w, height: h }, marks }, null, 2);
}

/** Copy to the clipboard; on failure return the JSON so the HUD can show it. */
export async function copyOrShow(json: string, count: number, clip?: { writeText(t: string): Promise<void> }): Promise<string> {
  try {
    if (!clip) throw new Error('no clipboard');
    await clip.writeText(json);
    return `Copied ${count} mark${count === 1 ? '' : 's'} to clipboard`;
  } catch {
    return `Clipboard unavailable: ${json.replace(/\s+/g, ' ')}`;
  }
}

export function marksSummary(marks: readonly Pt[], max = 6): string {
  if (marks.length === 0) return 'marks: none';
  const shown = marks.slice(0, max).map((m) => `(${m.x},${m.y})`).join(' ');
  return `marks ${marks.length}: ${shown}${marks.length > max ? ` +${marks.length - max} more` : ''}`;
}
