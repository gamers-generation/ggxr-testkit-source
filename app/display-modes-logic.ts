// SPDX-License-Identifier: GPL-3.0-only
// Pure logic of the display mode switch (P4.8 A1): no electron, no node. Used by main, the panel and the tests.
import type { DisplayMode } from './shared';

/** One entry of EnumDisplaySettingsEx as the PowerShell helper reports it. */
export interface RawMode { w: number; h: number; hz: number; bpp: number; flags: number }

/** One display device attached to the desktop (\\.\DISPLAYn) with its current mode, position and enumerated modes. */
export interface GdiDevice {
  name: string;
  primary: boolean;
  x: number; y: number; w: number; h: number; hz: number; bpp: number;
  /** DMDO_DEFAULT 0, 90 = 1, 180 = 2, 270 = 3. */
  orient: number;
  modes: RawMode[];
}

export const DM_INTERLACED = 2;
export const REQUIRED_BPP = 32;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Valid GDI device name, safe to put in a PowerShell script. */
export const isGdiName = (s: unknown): s is string => typeof s === 'string' && /^\\\\\.\\DISPLAY\d{1,3}$/.test(s);

export const modeKey = (m: Pick<DisplayMode, 'w' | 'h' | 'hz' | 'bpp'>): string => `${m.w}x${m.h}x${m.hz}x${m.bpp}`;
export const sameMode = (a: Pick<DisplayMode, 'w' | 'h' | 'hz'>, b: Pick<DisplayMode, 'w' | 'h' | 'hz'>): boolean => a.w === b.w && a.h === b.h && a.hz === b.hz;

/** 32 bpp, not interlaced, deduplicated by w x h x Hz x bpp, sorted by size then refresh (largest first). */
export function dedupeModes(raw: readonly RawMode[]): DisplayMode[] {
  const seen = new Map<string, DisplayMode>();
  for (const r of raw) {
    if (r.bpp !== REQUIRED_BPP || (r.flags & DM_INTERLACED) !== 0) continue;
    if (!(r.w > 0 && r.h > 0 && r.hz > 1)) continue; // hz 0 / 1 mean "hardware default" in GDI: not a real rate
    const m: DisplayMode = { w: r.w, h: r.h, hz: r.hz, bpp: r.bpp };
    seen.set(modeKey(m), m);
  }
  return [...seen.values()].sort((a, b) => b.w * b.h - a.w * a.h || b.w - a.w || b.hz - a.hz);
}

export interface ModeGroup { key: string; w: number; h: number; modes: DisplayMode[] }

/** Modes grouped by resolution, in the order dedupeModes returns them. */
export function groupModes(modes: readonly DisplayMode[]): ModeGroup[] {
  const groups: ModeGroup[] = [];
  for (const m of modes) {
    const key = `${m.w}×${m.h}`;
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) { g = { key, w: m.w, h: m.h, modes: [] }; groups.push(g); }
    g.modes.push(m);
  }
  return groups;
}

/** Only a mode the display lists may be applied (renderer input is untrusted). Returns the listed mode, or null. */
export function findListedMode(listed: readonly DisplayMode[], want: unknown): DisplayMode | null {
  if (typeof want !== 'object' || want === null) return null;
  const w = want as Record<string, unknown>;
  if (!finite(w.w) || !finite(w.h) || !finite(w.hz)) return null;
  const bpp = finite(w.bpp) ? w.bpp : REQUIRED_BPP;
  return listed.find((m) => m.w === w.w && m.h === w.h && m.hz === w.hz && m.bpp === bpp) ?? null;
}

export const fmtMode = (m: Pick<DisplayMode, 'w' | 'h' | 'hz'>): string => `${m.w}×${m.h} @ ${Number.isInteger(m.hz) ? m.hz : Math.round(m.hz * 1000) / 1000} Hz`;

/** Physical-pixel rectangle of an Electron display (bounds converted from DIP). */
export interface PhysRect { x: number; y: number; w: number; h: number }

export type DeviceMatch = { ok: true; device: GdiDevice } | { ok: false; error: string };

/**
 * Map an Electron display to its GDI device: same position and size, else the only device of that size,
 * else (one display, one device) that device. Anything else is an error rather than a guess.
 */
export function matchDevice(devices: readonly GdiDevice[], phys: PhysRect, displayCount: number): DeviceMatch {
  if (devices.length === 0) return { ok: false, error: 'Windows reported no active display devices.' };
  const exact = devices.filter((d) => d.x === phys.x && d.y === phys.y && d.w === phys.w && d.h === phys.h);
  if (exact.length === 1) return { ok: true, device: exact[0] };
  const bySize = devices.filter((d) => d.w === phys.w && d.h === phys.h);
  if (exact.length === 0 && bySize.length === 1) return { ok: true, device: bySize[0] };
  if (devices.length === 1 && displayCount === 1) return { ok: true, device: devices[0] };
  return { ok: false, error: `Could not match this display (${phys.w}×${phys.h} at ${phys.x}, ${phys.y}) to a Windows display device. Use Windows display settings for this one.` };
}

/** DISP_CHANGE_* from ChangeDisplaySettingsEx in plain words. */
export function describeChangeCode(code: number): string {
  switch (code) {
    case 0: return 'The mode was applied.';
    case 1: return 'Windows needs a restart to apply this mode.';
    case -1: return 'The driver could not apply this mode (the change failed).';
    case -2: return 'The display or driver does not support this mode.';
    case -3: return 'Windows could not write the setting (not updated).';
    case -4: return 'Windows rejected the request (bad flags).';
    case -5: return 'Windows rejected the request (bad parameter).';
    case -6: return 'The mode is not valid for the current multi-display layout (bad dual view).';
    default: return `Windows returned an unknown result (${code}).`;
  }
}

/** Rotated displays list their modes in the unrotated orientation, so they are left to Windows settings. */
export const ROTATED_ERROR = 'This display is rotated. Change its mode in Windows display settings.';
