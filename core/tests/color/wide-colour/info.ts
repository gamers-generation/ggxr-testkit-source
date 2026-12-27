// SPDX-License-Identifier: GPL-3.0-only
// Helpers for the wide colour swatches and the gamut / HDR readout. This is an indicator of what the browser/OS reports,
// NOT a measurement of the panel.
import type { DisplayInfo, DisplayIdentity } from '../../../types';

export interface MediaFlags {
  srgb: boolean | null;
  p3: boolean | null;
  rec2020: boolean | null;
  dynamicRangeHigh: boolean | null;
  videoDynamicRangeHigh: boolean | null;
}

type MM = (query: string) => { matches: boolean } | null | undefined;

/** Read the media queries through an injectable matchMedia (null = could not query). */
export function readMediaFlags(mm: MM | null): MediaFlags {
  const q = (s: string): boolean | null => {
    if (!mm) return null;
    try {
      const r = mm(s);
      return r ? !!r.matches : null;
    } catch { return null; }
  };
  return {
    srgb: q('(color-gamut: srgb)'),
    p3: q('(color-gamut: p3)'),
    rec2020: q('(color-gamut: rec2020)'),
    dynamicRangeHigh: q('(dynamic-range: high)'),
    videoDynamicRangeHigh: q('(video-dynamic-range: high)'),
  };
}

/** Highest gamut the browser claims. */
export function widestGamut(f: MediaFlags): 'rec2020' | 'p3' | 'srgb' | 'unknown' {
  if (f.rec2020) return 'rec2020';
  if (f.p3) return 'p3';
  if (f.srgb) return 'srgb';
  return 'unknown';
}

export type Level = 'ok' | 'no' | 'na';
/** screen: asked of the browser, so it describes the screen of the window that asked, not a chosen display. */
export interface Row { label: string; value: string; level: Level; screen?: true }

type Pt = [number, number];
const REF: Record<string, [Pt, Pt, Pt]> = {
  sRGB: [[0.64, 0.33], [0.30, 0.60], [0.15, 0.06]],
  'Display P3': [[0.68, 0.32], [0.265, 0.69], [0.15, 0.06]],
  'Rec.2020': [[0.708, 0.292], [0.170, 0.797], [0.131, 0.046]],
};

export function triArea(a: Pt, b: Pt, c: Pt): number {
  return Math.abs((a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1])) / 2);
}

/** EDID triangle area as a % of each reference triangle (xy plane). An area ratio, not coverage. */
export function primariesAreaPct(p: NonNullable<DisplayIdentity['primaries']>): Record<string, number> {
  const area = triArea(p.r, p.g, p.b);
  const out: Record<string, number> = {};
  for (const [k, t] of Object.entries(REF)) out[k] = Math.round((area / triArea(t[0], t[1], t[2])) * 100);
  return out;
}

const yn = (v: boolean | null): { value: string; level: Level } =>
  v === null ? { value: 'unknown', level: 'na' } : v ? { value: 'yes', level: 'ok' } : { value: 'no', level: 'no' };

const fmt2 = (p: Pt) => `${p[0].toFixed(3)}, ${p[1].toFixed(3)}`;

export interface InfoInput { flags: MediaFlags; display: DisplayInfo; cssP3: boolean | null; cssRec2020: boolean | null }

/** Build the rows shown on screen. */
export function buildRows(i: InfoInput): Row[] {
  const rows: Row[] = [];
  const add = (label: string, v: { value: string; level: Level }) => rows.push({ label, ...v, screen: true });
  const wg = widestGamut(i.flags);
  rows.push({ label: 'Browser reports widest gamut', value: wg === 'unknown' ? 'unknown' : wg === 'srgb' ? 'sRGB' : wg === 'p3' ? 'Display P3' : 'Rec.2020', level: wg === 'unknown' ? 'na' : wg === 'srgb' ? 'no' : 'ok', screen: true });
  add('color-gamut: srgb', yn(i.flags.srgb));
  add('color-gamut: p3', yn(i.flags.p3));
  add('color-gamut: rec2020', yn(i.flags.rec2020));
  add('dynamic-range: high (HDR)', yn(i.flags.dynamicRangeHigh));
  add('video-dynamic-range: high', yn(i.flags.videoDynamicRangeHigh));
  add('CSS color(display-p3) supported', yn(i.cssP3));
  add('CSS color(rec2020) supported', yn(i.cssRec2020));
  rows.push({ label: 'App-reported gamut / HDR', value: `${i.display.gamut || 'unknown'} / HDR ${i.display.hdr ? 'on' : 'off'}`, level: 'na' });
  rows.push({ label: 'Window', value: `${i.display.width}x${i.display.height} CSS px, dpr ${i.display.dpr}, ${i.display.hz ? i.display.hz + ' Hz' : 'refresh unknown'}`, level: 'na' });

  const id = i.display.identity;
  if (id) {
    const name = [id.makerName ?? id.makerCode, id.model].filter(Boolean).join(' ');
    if (name) rows.push({ label: 'EDID display', value: name, level: 'na' });
    if (id.primaries) {
      const p = id.primaries;
      rows.push({ label: 'EDID primaries xy (R, G, B, W)', value: `${fmt2(p.r)} | ${fmt2(p.g)} | ${fmt2(p.b)} | ${fmt2(p.white)}`, level: 'na' });
      const a = primariesAreaPct(p);
      rows.push({ label: 'EDID triangle area vs sRGB / P3 / 2020', value: `${a['sRGB']}% / ${a['Display P3']}% / ${a['Rec.2020']}% (area ratio, not coverage)`, level: 'na' });
    }
    if (id.hdr) {
      const h = id.hdr;
      const parts: string[] = [];
      if (h.maxLuminance !== undefined) parts.push(`max ${h.maxLuminance} nits`);
      if (h.maxFrameAvg !== undefined) parts.push(`frame avg ${h.maxFrameAvg} nits`);
      if (h.minLuminance !== undefined) parts.push(`min ${h.minLuminance} nits`);
      if (h.eotfs?.length) parts.push(`EOTF ${h.eotfs.join('/')}`);
      if (parts.length) rows.push({ label: 'EDID HDR metadata', value: parts.join(', '), level: 'na' });
    }
  }
  return rows;
}

export const SWATCHES = [
  { label: 'sRGB red', css: '#ff0000', note: 'srgb 1 0 0' },
  { label: 'Display P3 red', css: 'color(display-p3 1 0 0)', note: 'p3 1 0 0' },
  { label: 'Rec.2020 red', css: 'color(rec2020 1 0 0)', note: 'rec2020 1 0 0' },
] as const;

const VIEWER = 'Viewer, not a measurement. The three swatches are sRGB, Display P3 and Rec.2020 red.';
export const DISCLAIMER =
  `${VIEWER} If the three reds look identical, the display or the colour pipeline is limited to sRGB (or the OS is clamping).`;
/** The Android app does not ask for a wide-colour window, so matching reds say nothing about the display. */
export const DISCLAIMER_ANDROID =
  `${VIEWER} This app on Android may show colours only in sRGB, so matching reds do not prove the display is sRGB-only.`;

function cssSupports(v: string): boolean | null {
  try {
    return typeof CSS !== 'undefined' && CSS.supports ? CSS.supports('color', v) : null;
  } catch { return null; }
}

/** The gamut / HDR / EDID readout for this window's display (for the Display panel and the report). */
export function collectRows(display: DisplayInfo): Row[] {
  const mm = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? (q: string) => window.matchMedia(q) : null;
  return buildRows({ flags: readMediaFlags(mm), display, cssP3: cssSupports('color(display-p3 1 0 0)'), cssRec2020: cssSupports('color(rec2020 1 0 0)') });
}
