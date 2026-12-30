// SPDX-License-Identifier: GPL-3.0-only
// Controller mapping for the Android launcher and control panel (pure, unit-tested). The same roles as everywhere (A does,
// Y goes back): A selects, D-pad (and the left stick) move focus, B and Y go back, LB / RB previous / next tab, Start =
// Tests, RT = More (View and Controller on top), Select+Start = back to the test list, Select = swap displays. While a test
// runs on the external display the test-window mapping applies (core/runner/gamepad.ts testEffects) and is forwarded to the output page.
import type { PadAction } from '../../core/runner/gamepad';
import { focusables, type Dir, type PageFocus } from '../../core/ui/padfocus';
import { stepOrder, type ViewMode } from '../../core/ui/viewmode';
import { CATALOG } from '../../core/tests/catalog';
import type { ToOutput } from './output-protocol';
import type { TestEffect } from '../../core/runner/gamepad';

export type LauncherEffect =
  | { kind: 'focus'; dir: Dir }
  | { kind: 'activate' }
  | { kind: 'back' }
  | { kind: 'swap' }
  | { kind: 'tab'; delta: -1 | 1 }
  | { kind: 'goto'; tab: 'tests' | 'more' };

export function launcherEffects(actions: readonly PadAction[]): LauncherEffect[] {
  const out: LauncherEffect[] = [];
  for (const a of actions) {
    switch (a) {
      case 'up': case 'down': case 'left': case 'right': out.push({ kind: 'focus', dir: a }); break;
      case 'ok': out.push({ kind: 'activate' }); break;
      case 'back': case 'y': out.push({ kind: 'back' }); break;
      case 'swap': out.push({ kind: 'swap' }); break;
      case 'lb': out.push({ kind: 'tab', delta: -1 }); break;
      case 'rb': out.push({ kind: 'tab', delta: 1 }); break;
      case 'start': case 'close': out.push({ kind: 'goto', tab: 'tests' }); break;
      case 'select': out.push({ kind: 'goto', tab: 'more' }); break;
    }
  }
  return out;
}

/** Android's system Back and the controller's B / Y do the same, one step per press: stop a running measurement or
 *  change, leave an engaged control, close a dialog, stop the test, go back to the Tests tab. There: nothing (never quits). */
export interface LauncherBack {
  powerRunning: boolean; keepOpen: boolean; gate: boolean; engaged: boolean; layoutQuestion: boolean; fov: boolean;
  testRunning: 'output' | 'local' | null; tab: string;
}
export type LauncherBackStep = 'stop-power' | 'revert-mode' | 'cancel-gate' | 'leave-control' | 'skip-question' | 'close-fov' | 'stop-output' | 'stop-local' | 'tests-tab' | 'none';
export function launcherBack(s: LauncherBack): LauncherBackStep {
  if (s.powerRunning) return 'stop-power';
  if (s.keepOpen) return 'revert-mode';
  if (s.gate) return 'cancel-gate';
  if (s.engaged) return 'leave-control';
  if (s.layoutQuestion) return 'skip-question';
  if (s.testRunning === 'output') return 'stop-output';
  if (s.testRunning === 'local') return 'stop-local';
  if (s.fov) return 'close-fov';
  return s.tab === 'tests' ? 'none' : 'tests-tab';
}

/** The Tests tab in catalog order (also what LB / RB step through); the sync slate is left out. `current` stays in. */
export function launcherTestIds(known: (id: string) => boolean, view: ViewMode, current?: string | null): string[] {
  return stepOrder(CATALOG.flatMap((g) => g.ids).filter((id) => known(id) && id !== 'sync-slate'), view, current);
}

/** Default focus per launcher tab: the first control of its page (or the one marked data-pad-default). None while the control panel of a test on the external
 *  display covers the launcher. */
export function launcherPage(tab: string, outputRunning: boolean, get: (id: string) => HTMLElement): PageFocus {
  if (outputRunning) return { screen: 'output', main: null };
  return {
    screen: tab,
    main: () => {
      const els = focusables(get(`page-${tab}`));
      return els.find((e) => e.hasAttribute('data-pad-default')) ?? els[0] ?? null;
    },
  };
}

/** Previous / next entry of a list, wrapping; -1 when the current one is unknown or the list has fewer than two entries. */
export function stepId(ids: readonly string[], cur: string | null | undefined, delta: -1 | 1): string | null {
  if (ids.length < 2 || !cur) return null;
  const i = ids.indexOf(cur);
  return i < 0 ? null : ids[(i + delta + ids.length) % ids.length];
}

export interface OutCtx {
  /** Views of the running suite (null for a plain test) and the current view. */
  suite: readonly string[] | null;
  view?: string;
  stepView(views: readonly string[], cur: string | undefined, delta: -1 | 1): string | null;
}

/** Test effects -> what to do for a test running on the external display. */
export type OutAction =
  | { kind: 'send'; msg: ToOutput }
  | { kind: 'swap' }            // move the test to this screen
  | { kind: 'stop' }            // close (or Start): stop the test and show the list
  | { kind: 'step'; delta: -1 | 1 }; // previous / next test

export function outputActions(effects: readonly TestEffect[], c: OutCtx): OutAction[] {
  const out: OutAction[] = [];
  for (const fx of effects) {
    switch (fx.kind) {
      case 'gesture': out.push({ kind: 'send', msg: { t: 'gesture', gesture: fx.gesture } }); break;
      case 'hud': out.push({ kind: 'send', msg: { t: 'hud' } }); break;
      case 'key': out.push({ kind: 'send', msg: { t: 'key', key: fx.key, code: fx.code } }); break;
      case 'close': case 'menu': out.push({ kind: 'stop' }); break;
      case 'swap': out.push({ kind: 'swap' }); break;
      case 'view': {
        const v = c.suite ? c.stepView(c.suite, c.view, fx.delta) : null;
        if (v) out.push({ kind: 'send', msg: { t: 'view', view: v } }); else out.push({ kind: 'step', delta: fx.delta });
        break;
      }
    }
  }
  return out;
}

/** Throttle stick messages to the output page: at most one per `minMs`, plus a final zero frame when the sticks are released. */
export class StickSender {
  private last = -Infinity;
  private moving = false;
  constructor(private minMs = 33) {}
  /** The message to send now, or null. dtSec is the time since the last message sent, so the receiver integrates correctly. */
  next(a: { lx: number; ly: number; rx: number; ry: number }, t: number): ToOutput | null {
    const m = a.lx !== 0 || a.ly !== 0 || a.rx !== 0 || a.ry !== 0;
    if (!m && !this.moving) return null;
    if (m && t - this.last < this.minMs) return null;
    const dt = Number.isFinite(this.last) && this.moving ? (t - this.last) / 1000 : 0.016;
    this.moving = m;
    this.last = t;
    return { t: 'pad', lx: a.lx, ly: a.ly, rx: a.rx, ry: a.ry, dtSec: Math.max(0, Math.min(0.2, dt)) };
  }
}
