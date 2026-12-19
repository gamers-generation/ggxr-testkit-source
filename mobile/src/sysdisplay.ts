// SPDX-License-Identifier: GPL-3.0-only
// System-level display changes through the shell-user helper: probe parsing, reading current values, the journal of
// original values behind "Reset display", and the keep-or-revert flow for every change. Pure: the helper call and the
// keep dialog are injected, so all of it is unit-tested (sysdisplay.test.ts).
import { mustRevert, type KeepRevertOutcome } from './keep-revert';

// ---- helper replies (helper/HelperMain.kt) ----------------------------------------------------------------------------
export interface HelperResult { argv: string[]; exit: number; out: string; truncated?: boolean; timeout?: boolean; error?: string }
export interface HelperReply { ok: boolean; id?: number; results?: HelperResult[]; error?: string }
export type RunFn = (op: string, args?: Record<string, string>) => Promise<HelperReply>;

/** The display-related settings the helper allows (HelperOps.SETTINGS), with plain-language labels. */
export const SETTING_INFO: Record<string, { label: string; note: string; minSdk: number; needsReboot: boolean; onlyIfPresent?: boolean }> = {
  force_desktop_mode_on_external_displays: { label: 'Force desktop mode on external displays', note: 'Developer option. External displays get a desktop with windows and a taskbar where the phone supports it.', minSdk: 29, needsReboot: true },
  enable_freeform_support: { label: 'Freeform windows', note: 'Developer option. Lets apps open in resizable windows.', minSdk: 24, needsReboot: true },
  force_resizable_activities: { label: 'Force apps to be resizable', note: 'Developer option. Lets every app go into split screen and windows.', minSdk: 24, needsReboot: false },
  mirror_built_in_display: { label: 'Mirror this screen on the external display (off = extend)', note: 'Android 16 connected-display setting. Offered only when this phone already has it.', minSdk: 36, needsReboot: false, onlyIfPresent: true },
};

// ---- probe -------------------------------------------------------------------------------------------------------------
export interface Probe {
  sdk: number;
  /** cmd display set-/clear-user-preferred-display-mode exist (system-wide preferred mode). */
  userMode: boolean;
  userModeGet: boolean;
  /** wm size / wm density, and whether they take -d DISPLAY_ID. */
  wmSize: boolean;
  wmDensity: boolean;
  wmPerDisplay: boolean;
  /** Current value of each allowed setting; null = not set. */
  settings: Record<string, string | null>;
}

const ok = (r: HelperResult | undefined): r is HelperResult => !!r && r.exit === 0 && !r.timeout && !r.error;
const find = (rs: readonly HelperResult[], ...argv: string[]): HelperResult | undefined =>
  rs.find((r) => argv.every((a, i) => r.argv[i] === a));

/** Turns the probe op's raw outputs into what the panel can offer. Anything that failed counts as not available. */
export function parseProbe(rs: readonly HelperResult[]): Probe {
  const sdkR = find(rs, 'getprop', 'ro.build.version.sdk');
  const sdk = ok(sdkR) ? Number.parseInt(sdkR.out.trim(), 10) || 0 : 0;
  const disp = find(rs, 'cmd', 'display', 'help');
  const dHelp = ok(disp) ? disp.out : '';
  const win = find(rs, 'cmd', 'window', 'help');
  const wHelp = ok(win) ? win.out : '';
  const settings: Record<string, string | null> = {};
  for (const key of Object.keys(SETTING_INFO)) {
    const r = rs.find((x) => x.argv[0] === 'settings' && x.argv[1] === 'get' && x.argv[3] === key);
    settings[key] = ok(r) ? settingValue(r.out) : null;
  }
  return {
    sdk,
    userMode: /\bset-user-preferred-display-mode\b/.test(dHelp) && /\bclear-user-preferred-display-mode\b/.test(dHelp),
    userModeGet: /\bget-user-preferred-display-mode\b/.test(dHelp),
    wmSize: /^\s*size\b/m.test(wHelp),
    wmDensity: /^\s*density\b/m.test(wHelp),
    wmPerDisplay: /size[^\n]*-d\s+DISPLAY_ID/.test(wHelp) || /density[^\n]*-d\s+DISPLAY_ID/.test(wHelp),
    settings,
  };
}

export function settingValue(out: string): string | null {
  const v = out.trim();
  return v === '' || v === 'null' ? null : v;
}

/** `wm size -d N`: "Physical size: 1920x1080" and, when overridden, "Override size: 1280x720". */
export function parseWmSize(out: string): { physical: string | null; override: string | null } {
  const p = /Physical size:\s*(\d+x\d+)/.exec(out);
  const o = /Override size:\s*(\d+x\d+)/.exec(out);
  return { physical: p ? p[1] : null, override: o ? o[1] : null };
}

/** `wm density -d N`: "Physical density: 420" and, when overridden, "Override density: 320". */
export function parseWmDensity(out: string): { physical: number | null; override: number | null } {
  const p = /Physical density:\s*(\d+)/.exec(out);
  const o = /Override density:\s*(\d+)/.exec(out);
  return { physical: p ? Number(p[1]) : null, override: o ? Number(o[1]) : null };
}

export interface ModeSpec { width: number; height: number; refresh: number }

/** `cmd display get-user-preferred-display-mode`: "User preferred display mode: 1920 1080 60.0", or "...: null". */
export function parseUserMode(out: string): ModeSpec | null {
  const line = out.split('\n').find((l) => /preferred display mode/i.test(l)) ?? out;
  const after = line.includes(':') ? line.slice(line.indexOf(':') + 1) : line;
  if (/\bnull\b/i.test(after)) return null;
  const m = /(\d+)\s*[x ,]\s*(\d+)\D+?(\d+(?:\.\d+)?)/.exec(after);
  if (!m) return null;
  const width = Number(m[1]); const height = Number(m[2]); const refresh = Number(m[3]);
  return width > 0 && height > 0 && refresh > 0 ? { width, height, refresh } : null;
}

/** Text that `cmd`, `wm` and `settings` print on failure even when the exit code is 0. */
export function looksFailed(r: HelperResult | undefined): boolean {
  if (!r || r.exit !== 0 || r.timeout || r.error) return true;
  return /\b(Error|Exception|Unknown command|Invalid|not supported|Bad argument|usage:)/i.test(r.out);
}

// ---- values and the ops that set them -----------------------------------------------------------------------------------
/** A system value the app can change. null = "not set / system default" (restored with clear, reset or delete). */
export type SysValue =
  | { kind: 'user-mode'; display: number | null; mode: ModeSpec | null }
  | { kind: 'wm-size'; display: number; size: string | null }
  | { kind: 'wm-density'; display: number; density: number | null }
  | { kind: 'setting'; key: string; value: string | null };

export function valueKey(v: SysValue): string {
  switch (v.kind) {
    case 'user-mode': return `user-mode:${v.display ?? 'global'}`;
    case 'wm-size': return `wm-size:${v.display}`;
    case 'wm-density': return `wm-density:${v.display}`;
    case 'setting': return `setting:${v.key}`;
  }
}

const rate = (r: number): string => String(Math.round(r * 1000) / 1000);

/** The helper operation that makes the system hold `v`. */
export function opFor(v: SysValue): { op: string; args: Record<string, string> } {
  switch (v.kind) {
    case 'user-mode': {
      const d: Record<string, string> = v.display === null ? {} : { display: String(v.display) };
      return v.mode
        ? { op: 'user-mode-set', args: { width: String(v.mode.width), height: String(v.mode.height), refresh: rate(v.mode.refresh), ...d } }
        : { op: 'user-mode-clear', args: d };
    }
    case 'wm-size': return v.size ? { op: 'wm-size-set', args: { display: String(v.display), size: v.size } } : { op: 'wm-size-reset', args: { display: String(v.display) } };
    case 'wm-density': return v.density ? { op: 'wm-density-set', args: { display: String(v.display), density: String(v.density) } } : { op: 'wm-density-reset', args: { display: String(v.display) } };
    case 'setting': return v.value === null ? { op: 'setting-delete', args: { key: v.key } } : { op: 'setting-put', args: { key: v.key, value: v.value } };
  }
}

export function describe(v: SysValue): string {
  switch (v.kind) {
    case 'user-mode': return `${v.display === null ? 'System-wide' : `Display ${v.display}`} preferred mode: ${v.mode ? `${v.mode.width}×${v.mode.height} @ ${rate(v.mode.refresh)} Hz` : 'system default'}`;
    case 'wm-size': return `Display ${v.display} resolution: ${v.size ?? 'default'}`;
    case 'wm-density': return `Display ${v.display} density: ${v.density ? `${v.density} dpi` : 'default'}`;
    case 'setting': return `${SETTING_INFO[v.key]?.label ?? v.key}: ${v.value === null ? 'not set' : v.value === '1' ? 'on' : v.value === '0' ? 'off' : v.value}`;
  }
}

export function sameValue(a: SysValue, b: SysValue): boolean { return JSON.stringify(a) === JSON.stringify(b); }

/** Reads the current value of the same thing `like` refers to. Throws when the helper cannot read it. */
export async function readValue(like: SysValue, run: RunFn): Promise<SysValue> {
  const first = async (op: string, args: Record<string, string>): Promise<string> => {
    const r = await run(op, args);
    const res = r.results?.[0];
    if (!r.ok || !res || res.exit !== 0) throw new Error(r.error ?? `Could not read the current value (${op}).`);
    return res.out;
  };
  switch (like.kind) {
    case 'user-mode': {
      const out = await first('user-mode-get', like.display === null ? {} : { display: String(like.display) });
      return { kind: 'user-mode', display: like.display, mode: parseUserMode(out) };
    }
    case 'wm-size': return { kind: 'wm-size', display: like.display, size: parseWmSize(await first('wm-size-get', { display: String(like.display) })).override };
    case 'wm-density': return { kind: 'wm-density', display: like.display, density: parseWmDensity(await first('wm-density-get', { display: String(like.display) })).override };
    case 'setting': return { kind: 'setting', key: like.key, value: settingValue(await first('setting-get', { key: like.key })) };
  }
}

// ---- journal ----------------------------------------------------------------------------------------------------------
export interface JournalEntry { key: string; original: SysValue; at: string }
export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
export const JOURNAL_KEY = 'ggxr.android.systemChanges.v1';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * What the app changed and the value before its FIRST change of each thing. Kept in localStorage, so a crash, an app
 * restart or a reboot still leaves the way back. "Reset display" restores everything, newest first.
 */
export class Journal {
  private list: JournalEntry[] = [];
  constructor(private readonly kv: KV) {
    try {
      const raw = JSON.parse(kv.getItem(JOURNAL_KEY) ?? '[]') as unknown;
      if (Array.isArray(raw)) this.list = raw.filter((e): e is JournalEntry => isObj(e) && typeof e.key === 'string' && isObj(e.original) && typeof e.at === 'string');
    } catch { this.list = []; }
  }
  private save(): void { try { if (this.list.length) this.kv.setItem(JOURNAL_KEY, JSON.stringify(this.list)); else this.kv.removeItem(JOURNAL_KEY); } catch { /* storage full: in memory only */ } }
  entries(): readonly JournalEntry[] { return this.list; }
  has(key: string): boolean { return this.list.some((e) => e.key === key); }
  /** Records `original` unless this key already has an entry (the first original wins). */
  record(original: SysValue, at = new Date().toISOString()): void {
    const key = valueKey(original);
    if (this.has(key)) return;
    this.list.push({ key, original, at });
    this.save();
  }
  remove(key: string): void { this.list = this.list.filter((e) => e.key !== key); this.save(); }
  original(key: string): SysValue | undefined { return this.list.find((e) => e.key === key)?.original; }
}

export interface ChangeDeps {
  run: RunFn;
  /** The 15 s keep-or-revert dialog (on this phone's screen). No answer must resolve 'reverted'. */
  confirm(text: string): Promise<KeepRevertOutcome>;
}

export type ChangeResult = { outcome: 'kept' | 'reverted' | 'unchanged' } | { outcome: 'failed'; message: string };

/**
 * One system change: read the current value, journal it (first time only), apply, then keep-or-revert. No answer in
 * 15 s, Revert now or Back put the previous value back. If the change ends back at the journal's original, the journal
 * entry is dropped (nothing left to reset).
 */
export async function changeWithKeep(target: SysValue, journal: Journal, deps: ChangeDeps): Promise<ChangeResult> {
  let current: SysValue;
  try { current = await readValue(target, deps.run); } catch (e) { return { outcome: 'failed', message: String(e instanceof Error ? e.message : e) }; }
  if (sameValue(current, target)) return { outcome: 'unchanged' };
  journal.record(current);
  const key = valueKey(target);
  const { op, args } = opFor(target);
  let reply: HelperReply;
  try { reply = await deps.run(op, args); } catch (e) { return { outcome: 'failed', message: String(e instanceof Error ? e.message : e) }; }
  const res = reply.results?.[0];
  if (!reply.ok || looksFailed(res)) {
    // Put the old value back in case the command half-applied.
    try { await deps.run(opFor(current).op, opFor(current).args); } catch { /* best effort */ }
    dropIfOriginal(journal, key, current);
    return { outcome: 'failed', message: reply.error ?? (res?.out.trim().split('\n')[0] || 'The phone refused the change.') };
  }
  const outcome = await deps.confirm(describe(target));
  if (mustRevert(outcome) || outcome === 'cancelled') {
    const back = opFor(current);
    // If putting it back fails, the journal still holds the original: Reset display retries.
    const failed = { outcome: 'failed', message: 'Could not put the old value back. Press Reset display.' } as const;
    try {
      const r = await deps.run(back.op, back.args);
      if (!r.ok || looksFailed(r.results?.[0])) return failed;
    } catch { return failed; }
    dropIfOriginal(journal, key, current);
    return { outcome: 'reverted' };
  }
  dropIfOriginal(journal, key, target);
  return { outcome: 'kept' };
}

function dropIfOriginal(journal: Journal, key: string, now: SysValue): void {
  const o = journal.original(key);
  if (o && sameValue(o, now)) journal.remove(key);
}

/** Reset display: restore every journaled original, newest change first. Entries that fail stay for another try. */
export async function resetAll(journal: Journal, run: RunFn): Promise<{ restored: string[]; failed: string[] }> {
  const restored: string[] = []; const failed: string[] = [];
  for (const e of [...journal.entries()].reverse()) {
    const { op, args } = opFor(e.original);
    try {
      const r = await run(op, args);
      if (!r.ok || looksFailed(r.results?.[0])) throw new Error(r.error ?? 'refused');
      journal.remove(e.key);
      restored.push(describe(e.original));
    } catch { failed.push(describe(e.original)); }
  }
  return { restored, failed };
}

// ---- what works on this phone -------------------------------------------------------------------------------------------
export interface CapsInput { sdkInt: number; wirelessDebuggingSupported: boolean; hasKey: boolean; helperRunning: boolean; developerOptions: boolean | null }
export interface CapRow { control: string; state: 'yes' | 'no' | 'unknown'; why: string }

/** Rows for the "What works on this phone" table. Before the helper runs, helper-only rows say "start the helper". */
export function capabilityRows(c: CapsInput, p: Probe | null): CapRow[] {
  const rows: CapRow[] = [];
  rows.push({ control: 'Wireless debugging (for the helper)', state: c.wirelessDebuggingSupported ? 'yes' : 'no', why: c.wirelessDebuggingSupported ? `Android ${c.sdkInt >= 33 ? '13 or newer: pair once, then only switch Wireless debugging on' : '11 or 12: pair once; Wireless debugging turns off on every restart'}` : 'Needs Android 11 or newer. Older phones can use only the per-app settings above.' });
  rows.push({ control: 'Developer options', state: c.developerOptions === null ? 'unknown' : c.developerOptions ? 'yes' : 'no', why: c.developerOptions === false ? 'Turn on: Settings, About phone, tap Build number 7 times.' : c.developerOptions === null ? 'This Android version does not tell apps.' : 'On' });
  rows.push({ control: 'Paired with this phone', state: c.hasKey ? 'yes' : 'no', why: c.hasKey ? 'This app has its key. If starting fails with "did not accept", pair again.' : 'Pair once with a code from Wireless debugging.' });
  if (!p) {
    rows.push({ control: 'System display controls', state: 'unknown', why: c.wirelessDebuggingSupported ? 'Start the helper to check what this phone supports.' : 'Not available without Wireless debugging.' });
    return rows;
  }
  rows.push({ control: 'System-wide preferred display mode', state: p.userMode ? 'yes' : 'no', why: p.userMode ? 'cmd display user-preferred-display-mode' : 'Needs Android 13 or newer (cmd display has no user-preferred-display-mode here).' });
  rows.push({ control: 'Resolution override per display (wm size)', state: p.wmSize && p.wmPerDisplay ? 'yes' : 'no', why: p.wmSize && p.wmPerDisplay ? 'wm size -d' : p.wmSize ? 'wm size exists but not per display.' : 'wm size not found.' });
  rows.push({ control: 'Density override per display (wm density)', state: p.wmDensity && p.wmPerDisplay ? 'yes' : 'no', why: p.wmDensity && p.wmPerDisplay ? 'wm density -d' : 'wm density -d not found.' });
  for (const [key, info] of Object.entries(SETTING_INFO)) {
    const present = p.settings[key] !== null;
    const avail = p.sdk >= info.minSdk && (!info.onlyIfPresent || present);
    rows.push({ control: info.label, state: avail ? 'yes' : 'no', why: avail ? (info.needsReboot ? 'Takes effect after a restart.' : 'Takes effect straight away where the phone supports it.') : info.onlyIfPresent ? 'This phone has no such setting.' : `Needs Android API ${info.minSdk}.` });
  }
  return rows;
}
