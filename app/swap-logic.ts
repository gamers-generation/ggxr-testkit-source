// SPDX-License-Identifier: GPL-3.0-only
// "Swap displays": the decisions, pure (no Electron, no DOM). Who goes where, or why not. The Electron glue is
// swap-exec.ts, the Android glue mobile/src/swap.ts.
import { boundsVisible, centreOn, type Rect } from './window-state';

export interface SwapDisplay { id: number; bounds: Rect; workArea?: Rect }

export type SwapBlockCode = 'one-display' | 'mode' | 'power' | 'measuring' | 'quick' | 'countdown' | 'dialog' | 'gate' | 'local-file' | 'busy';
export interface SwapBlock { code: SwapBlockCode; /** A few words, shown next to the button. */ short: string; reason: string }

const B = (code: SwapBlockCode, short: string, reason: string): SwapBlock => ({ code, short, reason });
export const BLOCKS = {
  oneDisplay: B('one-display', 'one display', 'Only one display is connected'),
  noExternal: B('one-display', 'no external display', 'No external display is connected for the tests'),
  onSecond: B('one-display', 'app on second screen', 'The app is open on the second screen. Open it on the main screen to use both'),
  outputOff: B('one-display', 'second screen off', 'Tests on the second screen are turned off (Display tab)'),
  mode: B('mode', 'mode pending', 'A display mode change is waiting for Keep or Revert'),
  power: B('power', 'measuring power', 'A power measurement is in progress'),
  quick: B('quick', 'Quick check', 'The Quick check is running on this display'),
  countdown: B('countdown', 'starting', 'A synced start is counting down'),
  dialog: B('dialog', 'dialog open', 'Close the FOV from a photo dialog first'),
  gate: B('gate', 'warning', 'Answer the photosensitivity warning first'),
  localFile: B('local-file', 'phone-only file', 'This file is on the phone only and cannot play on the external display'),
  busy: B('busy', 'swapping', 'The displays are being swapped'),
} as const;
/** A test that is taking a timed measurement says why (TestModule.busy). */
export const measuringBlock = (reason: string): SwapBlock => B('measuring', 'measuring', reason.slice(0, 160));

const CODES: readonly SwapBlockCode[] = ['one-display', 'mode', 'power', 'measuring', 'quick', 'countdown', 'dialog', 'gate', 'local-file', 'busy'];
/** A block received over IPC or a message, checked. */
export function parseBlock(v: unknown): SwapBlock | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!CODES.includes(o.code as SwapBlockCode) || typeof o.short !== 'string' || typeof o.reason !== 'string') return null;
  return { code: o.code as SwapBlockCode, short: o.short.slice(0, 40), reason: o.reason.slice(0, 200) };
}

export interface SwapInput {
  displays: readonly SwapDisplay[];
  primaryId: number;
  /** Display the control panel is on. */
  panelId: number | null;
  /** Display the running test is on; null when no test is running. */
  testId: number | null;
  /** The selected target display (used when no test is running). */
  targetId: number | null;
  /** Reasons the app state gives for not swapping now, most important first. */
  blocks?: readonly SwapBlock[];
}

export type SwapPlan =
  | { ok: false; block: SwapBlock }
  | { ok: true; panelFrom: number; panelTo: number; /** Display the test (or the target) leaves. */ testFrom: number; /** The new target display. */ testTo: number; running: boolean };

/**
 * Panel and test trade displays. Only those two displays are involved, however many there are. When both are on the same
 * display (test opened over the panel, or the panel's own display selected), the test / target moves to another one.
 */
export function planSwap(i: SwapInput): SwapPlan {
  if (i.displays.length < 2) return { ok: false, block: BLOCKS.oneDisplay };
  if (i.blocks?.length) return { ok: false, block: i.blocks[0] };
  const has = (id: number | null): id is number => id !== null && i.displays.some((d) => d.id === id);
  const primary = has(i.primaryId) ? i.primaryId : i.displays[0].id;
  const panel = has(i.panelId) ? i.panelId : primary;
  const running = i.testId !== null;
  const wanted = running ? i.testId : i.targetId;
  const test = has(wanted) ? wanted : null;
  if (test !== null && test !== panel) return { ok: true, panelFrom: panel, panelTo: test, testFrom: test, testTo: panel, running };
  // Same display, or the target is gone: keep the panel, move the test / target to another display.
  const picked = has(i.targetId) && i.targetId !== panel ? i.targetId : (i.displays.find((d) => d.id !== panel && d.id !== primary) ?? i.displays.find((d) => d.id !== panel))!.id;
  return { ok: true, panelFrom: panel, panelTo: panel, testFrom: test ?? panel, testTo: picked, running };
}

const areaOf = (d: SwapDisplay): Rect => d.workArea ?? d.bounds;

/** Panel bounds on the destination: same size (clamped to it), centred on its work area. */
export function panelBoundsOn(d: SwapDisplay, current: Rect): Rect {
  return centreOn(areaOf(d), current.width, current.height);
}

/** New bounds for a panel that can no longer be reached (its display went away): the primary display. null = it is fine. */
export function rescueBounds(current: Rect, displays: readonly SwapDisplay[], primaryId: number): Rect | null {
  if (displays.length === 0 || boundsVisible(current, displays.map(areaOf))) return null;
  return panelBoundsOn(displays.find((d) => d.id === primaryId) ?? displays[0], current);
}

/** The display a result of the test window belongs to: while a swap is moving it, the one it is leaving. */
export function filingDisplayId(s: { swappingFrom: number | null; actualId: number }): number {
  return s.swappingFrom ?? s.actualId;
}

// ---- Android: the test moves between the phone screen and the external display ------------------------------------------
export type AndroidPlace = 'local' | 'output';
export interface AndroidSwapInput {
  /** Where a test is running now. */
  running: AndroidPlace | null;
  /** The external display output is shown and ready. */
  external: boolean;
  /** With no test running: tests are currently started on the phone although the external display is there. */
  preferPhone: boolean;
  blocks?: readonly SwapBlock[];
}
export type AndroidSwapPlan = { ok: false; block: SwapBlock } | { ok: true; to: AndroidPlace; move: boolean };

export function planAndroidSwap(i: AndroidSwapInput): AndroidSwapPlan {
  if (!i.external) return { ok: false, block: BLOCKS.noExternal };
  if (i.blocks?.length) return { ok: false, block: i.blocks[0] };
  if (i.running) return { ok: true, to: i.running === 'local' ? 'output' : 'local', move: true };
  return { ok: true, to: i.preferPhone ? 'output' : 'local', move: false };
}
