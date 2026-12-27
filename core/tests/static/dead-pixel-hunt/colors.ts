// SPDX-License-Identifier: GPL-3.0-only
// Pure, DOM-free colour logic for the colour fields.

export interface RGB { r: number; g: number; b: number }

export interface Preset { key: string; name: string; hex: string }

/** Preset order is fixed: hotkeys 1-8 map to this order. Exact sRGB 8-bit codes. */
export const PRESETS: readonly Preset[] = [
  { key: 'R', name: 'Red', hex: '#ff0000' },
  { key: 'G', name: 'Green', hex: '#00ff00' },
  { key: 'B', name: 'Blue', hex: '#0000ff' },
  { key: 'C', name: 'Cyan', hex: '#00ffff' },
  { key: 'M', name: 'Magenta', hex: '#ff00ff' },
  { key: 'Y', name: 'Yellow', hex: '#ffff00' },
  { key: 'W', name: 'White', hex: '#ffffff' },
  { key: 'K', name: 'Black', hex: '#000000' },
];

/** Parse '#rgb' or '#rrggbb' (case-insensitive, '#' required). Returns null if invalid. */
export function parseHex(str: unknown): RGB | null {
  if (typeof str !== 'string') return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(str.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

const h2 = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

/** Lower-case '#rrggbb'. */
export function toHex(c: RGB): string {
  return '#' + h2(c.r) + h2(c.g) + h2(c.b);
}

export function nextIndex(i: number, n: number = PRESETS.length): number {
  return (((i + 1) % n) + n) % n;
}

export function prevIndex(i: number, n: number = PRESETS.length): number {
  return (((i - 1) % n) + n) % n;
}

/** Digit keys '1'..'8' -> preset index 0..7, otherwise -1. */
export function presetIndexForKey(key: string): number {
  if (!/^[1-9]$/.test(key)) return -1;
  const i = Number(key) - 1;
  return i < PRESETS.length ? i : -1;
}

/** Index of the preset exactly matching rgb, or -1. */
export function presetIndexForColor(c: RGB): number {
  const hex = toHex(c);
  return PRESETS.findIndex((p) => p.hex === hex);
}

/** Step the preset list; a custom (non-preset) colour starts from the first / last preset. */
export function stepIndex(cur: number, d: 1 | -1): number {
  if (cur < 0) return d > 0 ? 0 : PRESETS.length - 1;
  return d > 0 ? nextIndex(cur) : prevIndex(cur);
}
