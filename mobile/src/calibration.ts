// SPDX-License-Identifier: GPL-3.0-only
// Per-display colour calibration for this app's test output: gamma, brightness and a white point (red / green / blue
// gains), applied as a lookup table in an SVG feComponentTransfer filter on the test stage. It changes only what this
// app draws on that display; Android and other apps are untouched. Also the per-display "test mode" (the display mode
// the app asks for while a test shows). Pure except applyLut, which touches the DOM.
import type { NativeDisplay, NativeMode } from './display-modes';

export interface Calibration { gamma: number; brightness: number; red: number; green: number; blue: number }
export interface Lut { r: number[]; g: number[]; b: number[] }

export const IDENTITY: Calibration = { gamma: 1, brightness: 1, red: 1, green: 1, blue: 1 };
export const LIMITS = { gamma: [0.5, 2], brightness: [0.2, 1], channel: [0.5, 1] } as const;
export const LUT_SIZE = 33;

const clamp = (v: unknown, lo: number, hi: number, dflt: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;

export function clampCal(c: Partial<Record<keyof Calibration, unknown>>): Calibration {
  return {
    gamma: clamp(c.gamma, LIMITS.gamma[0], LIMITS.gamma[1], 1),
    brightness: clamp(c.brightness, LIMITS.brightness[0], LIMITS.brightness[1], 1),
    red: clamp(c.red, LIMITS.channel[0], LIMITS.channel[1], 1),
    green: clamp(c.green, LIMITS.channel[0], LIMITS.channel[1], 1),
    blue: clamp(c.blue, LIMITS.channel[0], LIMITS.channel[1], 1),
  };
}

export const isIdentity = (c: Calibration): boolean =>
  Math.abs(c.gamma - 1) < 1e-4 && Math.abs(c.brightness - 1) < 1e-4 && Math.abs(c.red - 1) < 1e-4 && Math.abs(c.green - 1) < 1e-4 && Math.abs(c.blue - 1) < 1e-4;

/** out = gain × brightness × in^gamma, per channel, sampled at n points (encoded sRGB values 0..1). gamma > 1 darkens
 *  the mid-tones, < 1 lifts them; black stays black and the channel gains set the white point. */
export function lut(cal: Calibration, n = LUT_SIZE): Lut {
  const c = clampCal(cal);
  const ch = (gain: number): number[] => Array.from({ length: n }, (_, i) => {
    const x = i / (n - 1);
    return Math.round(Math.min(1, Math.max(0, gain * c.brightness * x ** c.gamma)) * 10000) / 10000;
  });
  return { r: ch(c.red), g: ch(c.green), b: ch(c.blue) };
}

/** Validates a LUT that came over the output protocol. */
export function validLut(v: unknown): Lut | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const arr = (a: unknown): number[] | null =>
    Array.isArray(a) && a.length >= 2 && a.length <= 256 && a.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1) ? (a as number[]) : null;
  const r = arr(o.r); const g = arr(o.g); const b = arr(o.b);
  return r && g && b ? { r, g, b } : null;
}

export const FILTER_ID = 'ggxr-cal';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Attribute values of the SVG filter (also what the unit tests check). color-interpolation-filters="sRGB" makes the
 *  table work on the encoded values, as the LUT means. */
export function tableValues(t: Lut): { R: string; G: string; B: string } {
  return { R: t.r.join(' '), G: t.g.join(' '), B: t.b.join(' ') };
}

/** Puts the LUT on the test stage (null removes it). The filter applies to canvas, WebGL and video children too. */
export function applyLut(stage: HTMLElement, t: Lut | null): void {
  document.getElementById(`${FILTER_ID}-svg`)?.remove();
  if (!t) { stage.style.filter = ''; return; }
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.id = `${FILTER_ID}-svg`;
  svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.setAttribute('aria-hidden', 'true');
  svg.style.position = 'absolute';
  const filter = document.createElementNS(SVG_NS, 'filter');
  filter.id = FILTER_ID;
  for (const [k, v] of [['color-interpolation-filters', 'sRGB'], ['x', '0'], ['y', '0'], ['width', '100%'], ['height', '100%']]) filter.setAttribute(k, v);
  const ct = document.createElementNS(SVG_NS, 'feComponentTransfer');
  const tv = tableValues(t);
  for (const c of ['R', 'G', 'B'] as const) {
    const fn = document.createElementNS(SVG_NS, `feFunc${c}`);
    fn.setAttribute('type', 'table');
    fn.setAttribute('tableValues', tv[c]);
    ct.append(fn);
  }
  filter.append(ct);
  svg.append(filter);
  document.body.append(svg);
  stage.style.filter = `url(#${FILTER_ID})`;
}

/** Stable identity of a display across reconnects: its EDID product (Android 12+), else built-in, else its name. */
export function displayKey(d: NativeDisplay): string {
  const p = d.product;
  if (p && (p.manufacturerPnpId || p.productId)) return `edid:${p.manufacturerPnpId ?? ''}:${p.productId ?? ''}:${p.name ?? ''}`;
  if (d.isDefault) return 'builtin';
  return `name:${d.name}`;
}

// ---- per-display stores --------------------------------------------------------------------------------------------------
interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void }
export const CAL_KEY = 'ggxr.android.calibration.v1';
export const TEST_MODE_KEY = 'ggxr.android.testMode.v1';

export interface CalibrationState { displays: Record<string, Calibration>; skipHdr: boolean }

export class CalibrationStore {
  private s: CalibrationState = { displays: {}, skipHdr: true };
  constructor(private readonly kv: KV) {
    try {
      const raw = JSON.parse(kv.getItem(CAL_KEY) ?? '{}') as Partial<CalibrationState>;
      if (raw && typeof raw.displays === 'object' && raw.displays) {
        for (const [k, v] of Object.entries(raw.displays)) if (v && typeof v === 'object') this.s.displays[k] = clampCal(v as Partial<Calibration>);
      }
      if (typeof raw?.skipHdr === 'boolean') this.s.skipHdr = raw.skipHdr;
    } catch { /* defaults */ }
  }
  private save(): void { try { this.kv.setItem(CAL_KEY, JSON.stringify(this.s)); } catch { /* session only */ } }
  get(key: string): Calibration { return this.s.displays[key] ?? IDENTITY; }
  set(key: string, c: Calibration): void {
    const v = clampCal(c);
    if (isIdentity(v)) delete this.s.displays[key]; else this.s.displays[key] = v;
    this.save();
  }
  get skipHdr(): boolean { return this.s.skipHdr; }
  set skipHdr(v: boolean) { this.s.skipHdr = v; this.save(); }
  /** The LUT for a test on this display, or null (no calibration, or an HDR test with skipHdr). */
  lutFor(key: string, hdrTest: boolean): Lut | null {
    const c = this.get(key);
    if (isIdentity(c) || (hdrTest && this.s.skipHdr)) return null;
    return lut(c);
  }
}

export interface ModeWant { width: number; height: number; refreshRate: number }

/** The mode of `modes` matching a saved test mode (mode ids can change when a display reconnects). */
export function matchMode(modes: readonly NativeMode[], want: ModeWant): NativeMode | null {
  return modes.find((m) => m.width === want.width && m.height === want.height && Math.abs(m.refreshRate - want.refreshRate) < 0.05) ?? null;
}

export class TestModeStore {
  private m: Record<string, ModeWant> = {};
  constructor(private readonly kv: KV) {
    try {
      const raw = JSON.parse(kv.getItem(TEST_MODE_KEY) ?? '{}') as Record<string, unknown>;
      for (const [k, v] of Object.entries(raw)) {
        const o = v as Record<string, unknown>;
        if (o && typeof o.width === 'number' && typeof o.height === 'number' && typeof o.refreshRate === 'number') this.m[k] = { width: o.width, height: o.height, refreshRate: o.refreshRate };
      }
    } catch { /* none */ }
  }
  get(key: string): ModeWant | null { return this.m[key] ?? null; }
  set(key: string, w: ModeWant | null): void {
    if (w) this.m[key] = { width: w.width, height: w.height, refreshRate: w.refreshRate }; else delete this.m[key];
    try { this.kv.setItem(TEST_MODE_KEY, JSON.stringify(this.m)); } catch { /* session only */ }
  }
}
