// SPDX-License-Identifier: GPL-3.0-only
// Pure, DOM-free position / layout maths shared by pursuit, persistence and sync-track.

export const SPEED_PRESETS = [480, 960, 1920] as const;
export const MIN_SPEED = 1;
export const MAX_SPEED = 20000;

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Positive modulo: result in [0, span). */
export function wrap(x: number, span: number): number {
  if (!(span > 0)) return 0;
  const r = x % span;
  return r < 0 ? r + span : r;
}

/** Locked-to-refresh step: whole device px per rAF frame (never below 1). */
export function lockedStep(speed: number, hz: number): number {
  if (!(speed > 0)) return 0;
  const h = hz > 0 && Number.isFinite(hz) ? hz : 60;
  return Math.max(1, Math.round(speed / h));
}

/** Speed actually shown on screen when locked: step x Hz. */
export function effectiveSpeed(step: number, hz: number): number {
  return step * hz;
}

/** Time-based position from elapsed rAF time (ms). `speed` is signed px/s. */
export function timePosition(origin: number, speed: number, elapsedMs: number, span: number): number {
  return wrap(origin + (speed * elapsedMs) / 1000, span);
}

/** Position carried across frames. Locked mode adds an exact integer each call; time mode uses rAF time. */
export class Mover {
  pos = 0;
  span = 1;
  speed = 480;
  dir: 1 | -1 = 1;
  locked = true;
  step = 8;
  private origin = 0;
  private mt0 = 0;

  configure(o: { span: number; speed: number; dir?: 1 | -1; locked: boolean; hz: number }, mt: number): void {
    this.span = Math.max(1, Math.round(o.span));
    this.speed = o.speed;
    this.dir = o.dir ?? 1;
    this.locked = o.locked;
    this.step = lockedStep(o.speed, o.hz);
    this.pos = wrap(this.pos, this.span);
    this.origin = this.pos;
    this.mt0 = mt;
  }

  /** Re-derive the locked step after the measured Hz changed (position is kept). */
  setHz(hz: number, mt: number): void {
    this.step = lockedStep(this.speed, hz);
    this.origin = this.pos;
    this.mt0 = mt;
  }

  /** Advance one frame. `mt` is the motion time in ms (excludes paused time). Returns the whole-pixel position. */
  next(mt: number, idx?: number): number {
    if (idx !== undefined) {
      // Phase-locked (shared t=0): position is a pure function of the frame index / elapsed time since t0.
      this.pos = this.locked
        ? wrap(this.dir * this.step * idx, this.span)
        : timePosition(0, this.dir * this.speed, mt, this.span);
    } else if (this.locked) this.pos = wrap(this.pos + this.dir * this.step, this.span);
    else this.pos = timePosition(this.origin, this.dir * this.speed, mt - this.mt0, this.span);
    return this.px;
  }

  /** Whole-pixel position in [0, span). */
  get px(): number {
    const r = Math.round(this.pos);
    return r >= this.span ? r - this.span : r;
  }
}

/** Next / previous speed. Presets clamp at the ends; a custom value jumps to the neighbouring preset. */
export function stepSpeed(cur: number, delta: 1 | -1): number {
  const P = SPEED_PRESETS;
  const i = P.indexOf(cur as (typeof P)[number]);
  if (i >= 0) return P[clamp(i + delta, 0, P.length - 1)];
  if (delta > 0) return P.find((s) => s > cur) ?? P[P.length - 1];
  for (let k = P.length - 1; k >= 0; k--) if (P[k] < cur) return P[k];
  return P[0];
}

/** Device px/s from the shared `speed` (select) and `customSpeed` params. */
export function speedFromParams(p: Record<string, unknown>): number {
  const sel = String(p.speed ?? '960');
  if (sel === 'custom') {
    const c = Number(p.customSpeed);
    return clamp(Number.isFinite(c) ? c : 960, MIN_SPEED, MAX_SPEED);
  }
  const n = Number(sel);
  return Number.isFinite(n) && n > 0 ? clamp(n, MIN_SPEED, MAX_SPEED) : 960;
}

/** Params that make `speedFromParams` return `speed`. */
export function paramsForSpeed(speed: number): Record<string, unknown> {
  return (SPEED_PRESETS as readonly number[]).includes(speed)
    ? { speed: String(speed) }
    : { speed: 'custom', customSpeed: speed };
}

/** True when the measured rate differs from the reported one by more than `tol` (default 1%). */
export function hzMismatch(measured: number, reported: number, tol = 0.01): boolean {
  if (!(measured > 0) || !(reported > 0)) return false;
  return Math.abs(measured - reported) / reported > tol;
}

export function formatHz(hz: number): string {
  return hz > 0 ? hz.toFixed(2) : '--';
}

/** Height of the bottom readout strip in device px. */
export function stripHeight(h: number): number {
  return clamp(Math.round(h / 18), 40, 120);
}

export function numParam(p: Record<string, unknown>, key: string, def: number): number {
  const n = Number(p[key]);
  return Number.isFinite(n) ? n : def;
}

export function cycle(i: number, delta: number, n: number): number {
  return (((i + delta) % n) + n) % n;
}

// ---- BFI (black frame insertion) schedule -------------------------------------------------

export type BfiMode = 'off' | 'half' | 'quarter';
export const BFI_MODES: BfiMode[] = ['off', 'half', 'quarter'];

/** True when this frame is a black frame. half = every other frame (Hz/2 alternation), quarter = 1 in 4. */
export function bfiBlack(frame: number, mode: BfiMode): boolean {
  if (mode === 'half') return frame % 2 === 1;
  if (mode === 'quarter') return frame % 4 === 3;
  return false;
}

/** Full-screen luminance alternation rate for a BFI mode. */
export function bfiFlickerHz(hz: number, mode: BfiMode): number {
  if (mode === 'half') return hz / 2;
  if (mode === 'quarter') return hz / 4;
  return 0;
}

export function parseBfi(v: unknown): BfiMode {
  return v === 'half' || v === 'quarter' ? v : 'off';
}

// ---- persistence matrix --------------------------------------------------------------------

export const OBJECT_GREYS = [0, 64, 112, 176, 255] as const;
export const BAND_GREYS = [32, 128, 224] as const;

export interface MatrixBand { y: number; h: number; bg: number }
export interface MatrixObject {
  col: number; row: number; grey: number; bg: number;
  y: number;          // top of the object (device px)
  phase: number;      // offset along the loop so the 5 objects in a band are equally spaced
}
export interface MatrixLayout {
  strip: number; usable: number; size: number; span: number;
  bands: MatrixBand[]; objects: MatrixObject[];
}

/** 5 object greys x 3 background greys (15 objects). Bands tile [0, h - strip) exactly. */
export function matrixLayout(w: number, h: number, sizeParam = 0): MatrixLayout {
  const strip = stripHeight(h);
  const usable = h - strip;
  const rows = BAND_GREYS.length;
  const bandH = Math.floor(usable / rows);
  const maxSize = Math.max(16, Math.floor(bandH * 0.7));
  const size = sizeParam > 0 ? clamp(Math.round(sizeParam), 16, maxSize) : Math.max(16, Math.floor(bandH * 0.6));
  const span = w + size;
  const bands: MatrixBand[] = [];
  const objects: MatrixObject[] = [];
  for (let r = 0; r < rows; r++) {
    const y = r * bandH;
    const bh = r === rows - 1 ? usable - y : bandH;
    bands.push({ y, h: bh, bg: BAND_GREYS[r] });
    for (let c = 0; c < OBJECT_GREYS.length; c++) {
      objects.push({
        col: c, row: r, grey: OBJECT_GREYS[c], bg: BAND_GREYS[r],
        y: y + Math.floor((bh - size) / 2),
        phase: Math.round((c * span) / OBJECT_GREYS.length),
      });
    }
  }
  return { strip, usable, size, span, bands, objects };
}

/** Left edge of an object whose leading edge travels along a loop of `span` px. */
export function loopX(pos: number, phase: number, span: number, size: number): number {
  return wrap(pos + phase, span) - size;
}

/** Original "GG ship": a chevron arrow pointing right, in a size x size box. */
export function shipPolygon(size: number): [number, number][] {
  const s = size;
  return [
    [s, Math.round(s / 2)],
    [0, 0],
    [Math.round(s * 0.3), Math.round(s / 2)],
    [0, s],
  ];
}

// ---- sync track ----------------------------------------------------------------------------

export function gcd(a: number, b: number): number {
  a = Math.abs(Math.round(a)); b = Math.abs(Math.round(b));
  while (b) { [a, b] = [b, a % b]; }
  return a;
}

export function lcm(a: number, b: number): number {
  const g = gcd(a, b);
  return g === 0 ? 0 : Math.round((Math.abs(a) / g) * Math.abs(b));
}

/**
 * Tick pitch in device px. A requested value > 0 is used as is (>= 2). Auto (0) picks the smallest multiple of the
 * per-frame step that is at least `minPitch`, so moving ticks line up with the fixed grid every pitch/step frames.
 */
export function tickPitch(step: number, requested: number, minPitch = 32): number {
  if (requested > 0) return Math.max(2, Math.round(requested));
  const s = Math.max(1, Math.round(step));
  return s * Math.ceil(minPitch / s);
}

/** Frames until moving ticks coincide with the fixed grid again. */
export function coincidenceFrames(pitch: number, step: number): number {
  const g = gcd(pitch, step);
  return g === 0 ? 0 : pitch / g;
}

/** Every 5th tick is tall, so the loop must be a multiple of 5 pitches and of the marker pitch. */
export function syncSpan(markerPitch: number, tick: number): number {
  return lcm(markerPitch, tick * 5);
}

/** x of each line with phase in [0, pitch) across [0, w). Test helper; scenes loop inline. */
export function tickPositions(w: number, pitch: number, phase: number): number[] {
  const out: number[] = [];
  for (let x = phase; x < w; x += pitch) out.push(x);
  return out;
}

export interface SyncLayout {
  strip: number; rowH: number;
  markers: { y: number; h: number };
  ticks: { y: number; h: number };
  grid: { y: number; h: number };
  checker: { y: number; h: number };
}

export function syncLayout(h: number): SyncLayout {
  const strip = stripHeight(h);
  const usable = h - strip;
  const rowH = Math.floor(usable / 4);
  return {
    strip, rowH,
    markers: { y: 0, h: rowH },
    ticks: { y: rowH, h: rowH },
    grid: { y: rowH * 2, h: rowH },
    checker: { y: rowH * 3, h: usable - rowH * 3 },
  };
}
