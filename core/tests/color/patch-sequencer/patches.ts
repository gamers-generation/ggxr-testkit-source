// SPDX-License-Identifier: GPL-3.0-only
// Patch sets, geometry, sequencing state machine and CSV for the patch sequencer.
// Everything here is pure (no DOM) so it can be unit tested for exact codes.
import { parseHex, pctCode, toHex, type PaintTarget, type RGB } from '../shared';

export interface Patch { name: string; rgb: RGB }

const P = (name: string, r: number, g: number, b: number): Patch => ({ name, rgb: { r, g, b } });

// ---------------------------------------------------------------- greyscale
/** Greyscale 0..100 % in `step` % increments. code = round(p * 255 / 100), R=G=B. */
export function greyscale(step: 5 | 10): Patch[] {
  const out: Patch[] = [];
  for (let p = 0; p <= 100; p += step) {
    const c = pctCode(p);
    out.push(P(`Grey ${p}%`, c, c, c));
  }
  return out;
}

// ------------------------------------------------- primaries / secondaries
const HUES: { key: string; name: string; v: [number, number, number] }[] = [
  { key: 'R', name: 'Red', v: [1, 0, 0] },
  { key: 'G', name: 'Green', v: [0, 1, 0] },
  { key: 'B', name: 'Blue', v: [0, 0, 1] },
  { key: 'C', name: 'Cyan', v: [0, 1, 1] },
  { key: 'M', name: 'Magenta', v: [1, 0, 1] },
  { key: 'Y', name: 'Yellow', v: [1, 1, 0] },
];

/** Primaries then secondaries (R,G,B,C,M,Y) at `pct` % of full code. 100% -> 255, 75% -> 191. */
export function primSec(pct: 100 | 75): Patch[] {
  const c = pctCode(pct);
  return HUES.map((h) => P(`${h.name} ${pct}%`, h.v[0] * c, h.v[1] * c, h.v[2] * c));
}

// --------------------------------------------------------------- saturation
/**
 * Saturation sweeps. Method (simple, documented, NOT luminance-matched):
 * linear interpolation in gamma-encoded sRGB code values between the 75% grey
 * (191,191,191, the "white-at-75%" reference) at 0% saturation and the 75% primary/secondary
 * (e.g. 191,0,0) at 100% saturation:  c = round(grey + s * (primary - grey)).
 * Steps 25/50/75/100 % for R,G,B,C,M,Y (24 patches). 100% equals the 75% primaries exactly.
 */
export function saturationSweeps(): Patch[] {
  const grey = pctCode(75);
  const out: Patch[] = [];
  for (const h of HUES) {
    for (const s of [25, 50, 75, 100]) {
      const f = (comp: number) => Math.round(grey + (s / 100) * (comp * grey - grey));
      out.push(P(`${h.name} sat ${s}%`, f(h.v[0]), f(h.v[1]), f(h.v[2])));
    }
  }
  return out;
}

// ------------------------------------------------------------ ColorChecker
/**
 * ColorChecker Classic 24: commonly published sRGB 8-bit approximations of the X-Rite/Macbeth
 * chart (D65, as tabulated by e.g. BabelColor "ColorChecker RGB coordinates" and the widely
 * reproduced Wikipedia/Imatest sRGB table). These are APPROXIMATIONS for display comparison,
 * not a calibrated reproduction of the physical chart (different sources differ by a few codes).
 */
export function colorChecker24(): Patch[] {
  return [
    P('CC01 Dark skin', 115, 82, 68),
    P('CC02 Light skin', 194, 150, 130),
    P('CC03 Blue sky', 98, 122, 157),
    P('CC04 Foliage', 87, 108, 67),
    P('CC05 Blue flower', 133, 128, 177),
    P('CC06 Bluish green', 103, 189, 170),
    P('CC07 Orange', 214, 126, 44),
    P('CC08 Purplish blue', 80, 91, 166),
    P('CC09 Moderate red', 193, 90, 99),
    P('CC10 Purple', 94, 60, 108),
    P('CC11 Yellow green', 157, 188, 64),
    P('CC12 Orange yellow', 224, 163, 46),
    P('CC13 Blue', 56, 61, 150),
    P('CC14 Green', 70, 148, 73),
    P('CC15 Red', 175, 54, 60),
    P('CC16 Yellow', 231, 199, 31),
    P('CC17 Magenta', 187, 86, 149),
    P('CC18 Cyan', 8, 133, 161),
    P('CC19 White 9.5', 243, 243, 242),
    P('CC20 Neutral 8', 200, 200, 200),
    P('CC21 Neutral 6.5', 160, 160, 160),
    P('CC22 Neutral 5', 122, 122, 121),
    P('CC23 Neutral 3.5', 85, 85, 85),
    P('CC24 Black 2', 52, 52, 52),
  ];
}

// ------------------------------------------------------------- custom list
export interface CustomParse { patches: Patch[]; errors: { line: number; message: string }[] }

export const MAX_CUSTOM = 1000;

/**
 * Parse a custom list: one `name,#rrggbb` per line (also `;` as a line separator, since the
 * settings UI may give a single-line text box). Blank lines and lines starting with `//` are
 * ignored. The colour is the text after the LAST comma, so names may contain commas.
 * Colour must be #rrggbb or #rgb. Invalid lines are skipped and reported (1-based line numbers).
 */
export function parseCustomList(text: unknown): CustomParse {
  const patches: Patch[] = [];
  const errors: { line: number; message: string }[] = [];
  if (typeof text !== 'string') return { patches, errors };
  const lines = text.split(/\r\n|\r|\n|;/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (raw === '' || raw.startsWith('//')) continue;
    const comma = raw.lastIndexOf(',');
    if (comma < 0) { errors.push({ line: i + 1, message: 'expected "name,#rrggbb"' }); continue; }
    const name = raw.slice(0, comma).trim();
    const rgb = parseHex(raw.slice(comma + 1).trim());
    if (name === '') { errors.push({ line: i + 1, message: 'empty name' }); continue; }
    if (!rgb) { errors.push({ line: i + 1, message: 'invalid colour (use #rrggbb)' }); continue; }
    if (patches.length >= MAX_CUSTOM) { errors.push({ line: i + 1, message: `more than ${MAX_CUSTOM} patches` }); break; }
    patches.push({ name: name.slice(0, 64), rgb });
  }
  return { patches, errors };
}

// ---------------------------------------------------------------- patch sets
export type SetId =
  | 'grey10' | 'grey5' | 'primsec100' | 'primsec75' | 'primsec-both'
  | 'colorchecker' | 'saturation' | 'custom';

export const SET_OPTIONS: { value: SetId; label: string }[] = [
  { value: 'grey10', label: 'Greyscale 0-100% (10% steps, 11)' },
  { value: 'grey5', label: 'Greyscale 0-100% (5% steps, 21)' },
  { value: 'primsec100', label: 'Primaries + secondaries 100% (6)' },
  { value: 'primsec75', label: 'Primaries + secondaries 75% (6)' },
  { value: 'primsec-both', label: 'Primaries + secondaries 100% and 75% (12)' },
  { value: 'colorchecker', label: 'ColorChecker 24 (approx. sRGB)' },
  { value: 'saturation', label: 'Saturation sweeps 25/50/75/100% (24)' },
  { value: 'custom', label: 'Custom list (see Custom list field)' },
];

export function buildSet(id: unknown, customText?: unknown): Patch[] {
  switch (id) {
    case 'grey5': return greyscale(5);
    case 'primsec100': return primSec(100);
    case 'primsec75': return primSec(75);
    case 'primsec-both': return [...primSec(100), ...primSec(75)];
    case 'colorchecker': return colorChecker24();
    case 'saturation': return saturationSweeps();
    case 'custom': {
      const r = parseCustomList(customText);
      return r.patches.length ? r.patches : greyscale(10);
    }
    default: return greyscale(10);
  }
}

// ----------------------------------------------------------------------- CSV
function csvCell(s: string): string {
  // Neutralise spreadsheet formula injection from user-supplied names.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV of the patch list: header `index,name,r,g,b,hex`, 1-based index, LF line endings, trailing LF. */
export function patchesToCsv(patches: Patch[]): string {
  const rows = ['index,name,r,g,b,hex'];
  patches.forEach((p, i) => {
    rows.push([i + 1, csvCell(p.name), p.rgb.r, p.rgb.g, p.rgb.b, toHex(p.rgb)].join(','));
  });
  return rows.join('\n') + '\n';
}

// ------------------------------------------------------------------ geometry
export type DisplayMode = 'full' | 'window';
export type Surround = 'black' | 'grey50';
export const SURROUND_RGB: Record<Surround, RGB> = {
  black: { r: 0, g: 0, b: 0 },
  grey50: { r: pctCode(50), g: pctCode(50), b: pctCode(50) }, // 128
};
export const WINDOW_AREAS = [10, 18, 25] as const;

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Centred window with `areaPct` % of the screen AREA at the screen's aspect ratio:
 * w = round(W*sqrt(a)), h = round(H*sqrt(a)), x = floor((W-w)/2), y = floor((H-h)/2).
 */
export function windowRect(W: number, H: number, areaPct: number): Rect {
  const s = Math.sqrt(Math.min(100, Math.max(0, areaPct)) / 100);
  const w = Math.min(W, Math.max(1, Math.round(W * s)));
  const h = Math.min(H, Math.max(1, Math.round(H * s)));
  return { x: Math.floor((W - w) / 2), y: Math.floor((H - h) / 2), w, h };
}

export interface PaintOpts { mode: DisplayMode; areaPct: number; surround: Surround }

/** Paint one patch (rgb) into a W x H device-pixel backing store. */
export function paintPatch(g: PaintTarget, W: number, H: number, rgb: RGB, o: PaintOpts): void {
  g.imageSmoothingEnabled = false;
  if (o.mode === 'window') {
    g.fillStyle = toHex(SURROUND_RGB[o.surround]);
    g.fillRect(0, 0, W, H);
    const r = windowRect(W, H, o.areaPct);
    g.fillStyle = toHex(rgb);
    g.fillRect(r.x, r.y, r.w, r.h);
  } else {
    g.fillStyle = toHex(rgb);
    g.fillRect(0, 0, W, H);
  }
}

/** Black sync frame (always full-field black regardless of mode). */
export function paintSync(g: PaintTarget, W: number, H: number): void {
  g.imageSmoothingEnabled = false;
  g.fillStyle = '#000000';
  g.fillRect(0, 0, W, H);
}

// -------------------------------------------------------- sequencing (pure)
export interface SeqOpts { count: number; dwell: number; syncMs: number; auto: boolean; loop: boolean }
export interface SeqState { index: number; phase: 'sync' | 'show'; remaining: number; paused: boolean }

export const MIN_DWELL_S = 1;   // keeps patch changes <= 1 Hz (well under the 3 Hz flash limit)
export const MAX_SYNC_MS = 500;

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Clamp user params: dwell >= 1 s, sync 0..500 ms. */
export function sanitizeSeq(o: { count: number; dwell: unknown; syncMs: unknown; auto: unknown; loop: unknown }): SeqOpts {
  return {
    count: Math.max(0, Math.floor(o.count)),
    dwell: Math.min(3600, Math.max(MIN_DWELL_S, num(o.dwell, 3))),
    syncMs: Math.min(MAX_SYNC_MS, Math.max(0, Math.round(num(o.syncMs, 0)))),
    auto: o.auto === true,
    loop: o.loop === true,
  };
}

export function seqGoTo(s: SeqState, index: number, o: SeqOpts): SeqState {
  const i = Math.min(Math.max(0, o.count - 1), Math.max(0, index));
  return o.syncMs > 0
    ? { ...s, index: i, phase: 'sync', remaining: o.syncMs / 1000 }
    : { ...s, index: i, phase: 'show', remaining: o.dwell };
}

/** Manual step (+1 / -1), wrapping around the list. */
export function seqStep(s: SeqState, dir: 1 | -1, o: SeqOpts): SeqState {
  if (o.count === 0) return s;
  return seqGoTo(s, (s.index + dir + o.count) % o.count, o);
}

export function seqStart(o: SeqOpts): SeqState {
  return seqGoTo({ index: 0, phase: 'show', remaining: o.dwell, paused: !o.auto }, 0, o);
}

/** Advance the clock by dt seconds. Auto-advances when not paused; stops at the end unless loop. */
export function seqTick(s: SeqState, dt: number, o: SeqOpts): SeqState {
  let st = s;
  let left = Math.max(0, dt);
  for (let guard = 0; guard < 10000 && left > 0; guard++) {
    if (st.phase === 'sync') {
      if (left < st.remaining) { st = { ...st, remaining: st.remaining - left }; left = 0; }
      else { left -= st.remaining; st = { ...st, phase: 'show', remaining: o.dwell }; }
      continue;
    }
    if (st.paused || !o.auto) return st;
    if (left < st.remaining) { st = { ...st, remaining: st.remaining - left }; left = 0; break; }
    left -= st.remaining;
    if (st.index + 1 < o.count) st = seqGoTo(st, st.index + 1, o);
    else if (o.loop) st = seqGoTo(st, 0, o);
    else return { ...st, remaining: 0, paused: true };
  }
  return st;
}

export function hudText(p: Patch, s: SeqState, o: SeqOpts): string {
  const { r, g, b } = p.rgb;
  const tail = s.paused || !o.auto ? 'paused' : `next in ${Math.max(0, s.remaining).toFixed(1)}s`;
  return `${p.name}  ${s.index + 1}/${o.count}  RGB ${r},${g},${b}  ${toHex(p.rgb)}  ${tail}`;
}
