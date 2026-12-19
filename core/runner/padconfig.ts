// SPDX-License-Identifier: GPL-3.0-only
// Controller settings (pure + injectable storage): layout detection, remap rules, persistence, button names and hints.
import { BIND_ROLES, DEFAULT_BINDINGS, swapIdx, type BindAction, type Bindings, type PadConfig } from './gamepad';

export type PadLayout = 'xbox' | 'nintendo' | 'playstation';
export type LayoutChoice = 'auto' | PadLayout;

export interface PadSettings { layout: LayoutChoice; bindings: Bindings }
export const STORAGE_KEY = 'ggxr.input';
/** Buttons that can be bound (face, shoulders, triggers, Select, Start, stick clicks). D-pad and sticks are fixed. */
export const BINDABLE_MAX = 11;

export const defaultSettings = (): PadSettings => ({ layout: 'auto', bindings: { ...DEFAULT_BINDINGS } });

/** Guess the layout from a Gamepad.id string (Chrome: "Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)",
 *  Firefox: "057e-2009-Pro Controller"). Anything unknown is treated as Xbox. */
export function detectLayout(id: string | null | undefined): PadLayout {
  const s = (id ?? '').toLowerCase();
  if (/\b057e\b|pro controller|joy-?con|nintendo|switch/.test(s)) return 'nintendo';
  if (/xbox|\b045e\b|xinput/.test(s)) return 'xbox';
  if (/\b054c\b|dualsense|dualshock|playstation|\bps[345]\b|sony/.test(s)) return 'playstation';
  return 'xbox';
}

export const effectiveLayout = (s: PadSettings, id: string | null | undefined): PadLayout => (s.layout === 'auto' ? detectLayout(id) : s.layout);

export function configFor(s: PadSettings, layout: PadLayout, sticksAsDirs: boolean): PadConfig {
  return { bindings: s.bindings, nintendo: layout === 'nintendo', sticksAsDirs };
}

/** Bind `role` to the button `idx` (Xbox label space). A button belongs to one role: if another role had it, the two swap.
 *  'close' (hold) may share a button with a tap role. idx null unbinds. Returns a new object. */
export function rebind(b: Bindings, role: BindAction, idx: number | null): Bindings {
  const out: Bindings = { ...b };
  const old = b[role];
  out[role] = idx;
  if (idx !== null && role !== 'close') {
    for (const r of BIND_ROLES) if (r !== role && r !== 'close' && b[r] === idx) out[r] = old;
  }
  return out;
}

/** The pressed physical button (standard index) -> the label-space index to store, or null if it cannot be bound. */
export function captureIndex(phys: number, nintendo: boolean): number | null {
  if (!Number.isInteger(phys) || phys < 0 || phys > BINDABLE_MAX) return null;
  return swapIdx(phys, nintendo);
}

/** First newly pressed bindable button between two button snapshots, as a physical index. */
export function newlyPressed(prev: readonly boolean[] | null, cur: readonly boolean[]): number | null {
  if (!prev) return null;
  for (let i = 0; i <= BINDABLE_MAX; i++) if (cur[i] && !prev[i]) return i;
  return null;
}

export function sanitizeSettings(raw: unknown): PadSettings {
  const d = defaultSettings();
  if (!raw || typeof raw !== 'object') return d;
  const o = raw as Record<string, unknown>;
  const layout: LayoutChoice = o.layout === 'xbox' || o.layout === 'nintendo' || o.layout === 'playstation' || o.layout === 'auto' ? o.layout : 'auto';
  const b = (o.bindings && typeof o.bindings === 'object' ? o.bindings : {}) as Record<string, unknown>;
  const bindings: Bindings = { ...DEFAULT_BINDINGS };
  for (const r of BIND_ROLES) {
    const v = b[r];
    if (v === null) bindings[r] = null;
    else if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= BINDABLE_MAX) bindings[r] = v;
  }
  // A button belongs to one tap role: drop later duplicates back to their default (or unbind when that is taken too).
  const seen = new Set<number>();
  for (const r of BIND_ROLES) {
    if (r === 'close') continue;
    const v = bindings[r];
    if (v === null) continue;
    if (seen.has(v)) bindings[r] = null; else seen.add(v);
  }
  return { layout, bindings };
}

export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void }

export function loadSettings(storage: KV | null | undefined): PadSettings {
  try {
    const t = storage?.getItem(STORAGE_KEY);
    return t ? sanitizeSettings(JSON.parse(t)) : defaultSettings();
  } catch { return defaultSettings(); }
}

export function saveSettings(storage: KV | null | undefined, s: PadSettings): void {
  try { storage?.setItem(STORAGE_KEY, JSON.stringify(s)); } catch { /* storage unavailable: kept in memory only */ }
}

// --- names ---------------------------------------------------------------------------------------------------------

const NAMES: Record<PadLayout, string[]> = {
  xbox: ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'LS', 'RS'],
  nintendo: ['B', 'A', 'Y', 'X', 'L', 'R', 'ZL', 'ZR', '-', '+', 'LS', 'RS'], // by physical position (0 = south)
  playstation: ['\u2715', '\u25CB', '\u25A1', '\u25B3', 'L1', 'R1', 'L2', 'R2', 'Create', 'Options', 'L3', 'R3'],
};

/** The name printed on the button a binding (label-space index) points at, for this layout. */
export function bindingName(layout: PadLayout, idx: number | null): string {
  if (idx === null) return 'none';
  return NAMES[layout][swapIdx(idx, layout === 'nintendo')] ?? `#${idx}`;
}

export const ROLE_LABEL: Record<BindAction, string> = {
  a: 'Select / play and pause',
  b: 'Next',
  x: 'Previous',
  y: 'Alternate view / change display',
  lb: 'Previous test',
  rb: 'Next test',
  start: 'Menu / test list',
  select: 'Info (HUD)',
  close: 'Close (hold)',
};

export const LAYOUT_LABEL: Record<LayoutChoice, string> = { auto: 'Auto-detect', xbox: 'Xbox', nintendo: 'Nintendo', playstation: 'PlayStation' };

// --- hints ----------------------------------------------------------------------------------------------------------

export type HintContext = 'media' | 'test' | 'panel' | 'launcher';
export interface Hint { key: string; label: string; role?: BindAction }

/** Hint row for a context: key text is the name on the button for the active layout and bindings. */
export function hintsFor(ctx: HintContext, layout: PadLayout, b: Bindings): Hint[] {
  const k = (r: BindAction): string => bindingName(layout, b[r]);
  const close: Hint = { key: `Hold ${k('close')}`, label: 'Close', role: 'close' };
  if (ctx === 'media') {
    return [
      { key: k('a'), label: 'Play / pause', role: 'a' }, { key: k('x'), label: 'Prev', role: 'x' }, { key: k('b'), label: 'Next', role: 'b' },
      { key: 'LS', label: 'Scrub' }, { key: 'RS', label: 'Fine' }, { key: k('select'), label: 'Info', role: 'select' }, close,
    ];
  }
  if (ctx === 'test') {
    return [
      { key: k('a'), label: 'Select', role: 'a' }, { key: `${k('x')} ${k('b')}`, label: 'Prev / next' },
      { key: `${k('lb')} ${k('rb')}`, label: 'Test' }, { key: 'RS', label: 'Adjust' },
      { key: k('select'), label: 'HUD', role: 'select' }, { key: k('start'), label: 'List', role: 'start' }, close,
    ];
  }
  if (ctx === 'launcher') {
    return [
      { key: 'D-pad', label: 'Move' }, { key: k('a'), label: 'Select', role: 'a' }, { key: `${k('lb')} ${k('rb')}`, label: 'Tab' },
      { key: 'RS', label: 'Adjust' }, { key: k('start'), label: 'Tests', role: 'start' }, { key: k('select'), label: 'Controller', role: 'select' },
    ];
  }
  return [
    { key: 'D-pad', label: 'Move' }, { key: k('a'), label: 'Open', role: 'a' }, { key: `${k('lb')} ${k('rb')}`, label: 'Test' },
    { key: k('y'), label: 'Display', role: 'y' }, { key: 'RS', label: 'Adjust' }, { key: k('start'), label: 'Home', role: 'start' }, { key: k('select'), label: 'Info / scorecard', role: 'select' },
  ];
}
