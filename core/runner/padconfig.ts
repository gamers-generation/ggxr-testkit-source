// SPDX-License-Identifier: GPL-3.0-only
// Controller settings (pure + injectable storage): layout detection, remap rules, persistence, button names and hints.
import { BIND_ROLES, DEFAULT_BINDINGS, swapIdx, type BindAction, type Bindings, type PadConfig } from './gamepad';

export type PadLayout = 'xbox' | 'nintendo' | 'playstation';
export type LayoutChoice = 'auto' | PadLayout;

/** `asked`: the "Press the button marked A" question was answered or skipped. */
export interface PadSettings { layout: LayoutChoice; bindings: Bindings; asked: boolean }
export const STORAGE_KEY = 'ggxr.input';
/** 3 = Swap displays on Select, info on RT. 2 (unpublished builds) had them the other way round; settings without a
 *  version are version 1 (up to 0.1.x). Older versions are migrated. */
export const SETTINGS_VERSION = 3;
/** Buttons that can be bound (face, shoulders, triggers, Select, Start, stick clicks). D-pad and sticks are fixed. */
export const BINDABLE_MAX = 11;

export const defaultSettings = (): PadSettings => ({ layout: 'auto', bindings: { ...DEFAULT_BINDINGS }, asked: false });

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

export function configFor(s: PadSettings, layout: PadLayout, sticksAsDirs: boolean, media = false): PadConfig {
  return { bindings: s.bindings, nintendo: layout === 'nintendo', sticksAsDirs, media };
}

/** Which layout the button the user pressed for "marked A" means: south = Xbox, east = Nintendo, anything else = skip. */
export const layoutFromA = (phys: number): 'xbox' | 'nintendo' | null => (phys === 0 ? 'xbox' : phys === 1 ? 'nintendo' : null);

/** Bind `role` to the button `idx` (Xbox label space). A button belongs to one role: if another role had it, the two swap.
 *  idx null unbinds. Returns a new object. */
export function rebind(b: Bindings, role: BindAction, idx: number | null): Bindings {
  const out: Bindings = { ...b };
  const old = b[role];
  out[role] = idx;
  if (idx !== null) for (const r of BIND_ROLES) if (r !== role && b[r] === idx) out[r] = old;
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

/** The defaults up to 0.1.4 (version 1 settings). `close` was the hold-to-close button; `swap` came in 0.1.4. */
const V1_DEFAULTS: Readonly<Record<string, number>> = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, start: 9, select: 8, swap: 7, close: 1 };

/** The defaults of version 2 (P5.0: Y is Back, LT the alternate view), before Select and RT traded places. */
const V2_DEFAULTS: Readonly<Record<string, number>> = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, alt: 6, start: 9, select: 8, swap: 7 };

const validButton = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= BINDABLE_MAX;

function readBindings(b: Record<string, unknown>, roles: readonly BindAction[]): Bindings {
  const bindings: Bindings = { ...DEFAULT_BINDINGS };
  for (const r of roles) {
    const v = b[r];
    if (v === null) bindings[r] = null;
    else if (validButton(v)) bindings[r] = v;
  }
  // A button belongs to one role: saved choices win over filled-in defaults, later duplicates are unbound.
  const seen = new Set<number>();
  for (const stored of [true, false]) {
    for (const r of roles) {
      if ((b[r] === null || validButton(b[r])) !== stored) continue;
      const v = bindings[r];
      if (v === null) continue;
      if (seen.has(v)) bindings[r] = null; else seen.add(v);
    }
  }
  return bindings;
}

/** Version 2 bindings -> version 3: untouched old defaults move to the new ones, anything else is custom and kept. */
function migrateV2(raw: Record<string, unknown>): Bindings {
  return BIND_ROLES.every((r) => raw[r] === V2_DEFAULTS[r]) ? { ...DEFAULT_BINDINGS } : readBindings(raw, BIND_ROLES);
}

/** Version 1 bindings -> the current version. People on the old defaults get the new ones. Custom bindings are kept, and Back (the
 *  old Y) and the alternate view (LT) get a free button when they have none and one exists. */
export function migrateBindings(raw: Record<string, unknown>): Bindings {
  const custom = Object.entries(V1_DEFAULTS).some(([r, d]) => (raw[r] === null || validButton(raw[r])) && raw[r] !== d);
  if (!custom) return { ...DEFAULT_BINDINGS };
  const kept = readBindings(raw, BIND_ROLES.filter((r) => r !== 'alt'));
  kept.alt = null;
  const used = new Set(BIND_ROLES.map((r) => kept[r]));
  // Swap (new in 0.1.4) and Info traded defaults: a role that was never saved and whose default is taken gets the other one.
  for (const role of ['swap', 'select'] as const) {
    if (kept[role] !== null || raw[role] === null || validButton(raw[role])) continue;
    const free = [DEFAULT_BINDINGS.swap as number, DEFAULT_BINDINGS.select as number].find((i) => !used.has(i));
    if (free !== undefined) { kept[role] = free; used.add(free); }
  }
  for (const role of ['y', 'alt'] as const) {
    if (kept[role] !== null) continue;
    const free = [DEFAULT_BINDINGS[role] as number, 10, 11, ...Array.from({ length: BINDABLE_MAX + 1 }, (_, i) => i)].find((i) => !used.has(i));
    if (free !== undefined) { kept[role] = free; used.add(free); }
  }
  return kept;
}

export function sanitizeSettings(raw: unknown): PadSettings {
  const d = defaultSettings();
  if (!raw || typeof raw !== 'object') return d;
  const o = raw as Record<string, unknown>;
  const layout: LayoutChoice = o.layout === 'xbox' || o.layout === 'nintendo' || o.layout === 'playstation' || o.layout === 'auto' ? o.layout : 'auto';
  const b = (o.bindings && typeof o.bindings === 'object' ? o.bindings : {}) as Record<string, unknown>;
  const bindings = o.v === SETTINGS_VERSION ? readBindings(b, BIND_ROLES) : o.v === 2 ? migrateV2(b) : migrateBindings(b);
  // Someone who already chose a layout is not asked again.
  return { layout, bindings, asked: o.asked === true || layout !== 'auto' };
}

export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void }

export function loadSettings(storage: KV | null | undefined): PadSettings {
  try {
    const t = storage?.getItem(STORAGE_KEY);
    return t ? sanitizeSettings(JSON.parse(t)) : defaultSettings();
  } catch { return defaultSettings(); }
}

export function saveSettings(storage: KV | null | undefined, s: PadSettings): void {
  try { storage?.setItem(STORAGE_KEY, JSON.stringify({ v: SETTINGS_VERSION, ...s })); } catch { /* storage unavailable: kept in memory only */ }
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
  b: 'Next (Back in menus)',
  x: 'Previous (Favourite in lists)',
  y: 'Back',
  lb: 'Previous view or test',
  rb: 'Next view or test',
  alt: 'Alternate view (in tests)',
  start: 'Menu / test list',
  select: 'Info (HUD)',
  swap: 'Swap displays',
};

export const LAYOUT_LABEL: Record<LayoutChoice, string> = { auto: 'Auto-detect', xbox: 'Xbox', nintendo: 'Nintendo', playstation: 'PlayStation' };

// --- hints ----------------------------------------------------------------------------------------------------------

export type HintContext = 'media' | 'movie' | 'test' | 'panel' | 'launcher';
export interface Hint { key: string; label: string; role?: BindAction }
/** What the hints depend on. kind: the focused item in the panel / launcher ('row' = a test in the list, 'value' = a
 *  slider or select, 'engaged' = one being changed). */
/** swap: false = swapping is not possible right now, so it is not hinted. */
export interface HintFocus { kind?: 'row' | 'open' | 'button' | 'value' | 'engaged' | 'none'; back?: boolean; views?: boolean; alt?: boolean; swap?: boolean; favourite?: boolean }
export const MAX_HINTS = 5;

/** Hint row for a context, at most MAX_HINTS and only what works there: key text is the name on the button for the active
 *  layout and bindings. */
export function hintsFor(ctx: HintContext, layout: PadLayout, b: Bindings, f: HintFocus = {}): Hint[] {
  const out: Hint[] = [];
  const add = (roles: BindAction | [BindAction, BindAction], label: string): void => {
    const list = Array.isArray(roles) ? roles : [roles];
    if (list.some((r) => b[r] === null)) return;
    out.push({ key: list.map((r) => bindingName(layout, b[r])).join(' '), label, role: list[0] });
  };
  if (ctx === 'media' || ctx === 'movie') {
    add('a', 'Play / pause'); add(['x', 'b'], 'Prev / next');
    out.push({ key: 'LS', label: 'Seek' });
    add('y', 'Back');
    if (ctx === 'movie') add(['lb', 'rb'], 'Playlist'); else add('select', 'Info');
  } else if (ctx === 'test') {
    add('a', 'Select'); add(['x', 'b'], 'Prev / next'); add('y', 'Back');
    add(['lb', 'rb'], f.views ? 'View' : 'Test');
    if (f.alt) add('alt', 'Alternate'); else out.push({ key: 'RS', label: 'Adjust' });
  } else if (f.kind === 'engaged') {
    out.push({ key: 'D-pad', label: 'Change' });
    add('a', 'Done'); add('y', 'Done');
  } else {
    if (f.kind !== 'none') add('a', f.kind === 'row' || f.kind === 'open' ? 'Open' : f.kind === 'value' ? 'Adjust' : 'Select');
    else out.push({ key: 'D-pad', label: 'Move' });
    if (f.kind === 'row' && ctx === 'panel' && f.favourite !== false) add('x', 'Favourite');
    if (f.back) add('y', 'Back');
    if (f.kind === 'value') out.push({ key: 'RS', label: 'Change' });
    if (ctx === 'launcher') add(['lb', 'rb'], 'Tab'); else if (f.views) add(['lb', 'rb'], 'View');
    if (f.swap !== false) add('swap', 'Swap displays');
  }
  return out.slice(0, MAX_HINTS);
}
