// SPDX-License-Identifier: GPL-3.0-only
// Controller mapping for the Android launcher and control panel (pure, unit-tested). The same roles as everywhere:
// A select/activate, D-pad (and the left stick) move focus, X / B and LB / RB previous / next tab, Start = Tests, Select = Controller,
// hold B or Select+Start = back to the test list. While a test runs on the external display the test-window mapping applies
// (core/runner/gamepad.ts testEffects) and is forwarded to the output page.
import type { PadAction } from '../../core/runner/gamepad';
import type { Dir } from '../../core/ui/padfocus';
import type { ToOutput } from './output-protocol';
import type { TestEffect } from '../../core/runner/gamepad';

export type LauncherEffect =
  | { kind: 'focus'; dir: Dir }
  | { kind: 'activate' }
  | { kind: 'tab'; delta: -1 | 1 }
  | { kind: 'goto'; tab: 'tests' | 'controller' };

export function launcherEffects(actions: readonly PadAction[]): LauncherEffect[] {
  const out: LauncherEffect[] = [];
  for (const a of actions) {
    switch (a) {
      case 'up': case 'down': case 'left': case 'right': out.push({ kind: 'focus', dir: a }); break;
      case 'a': out.push({ kind: 'activate' }); break;
      case 'x': case 'lb': out.push({ kind: 'tab', delta: -1 }); break;
      case 'b': case 'rb': out.push({ kind: 'tab', delta: 1 }); break;
      case 'start': case 'close': out.push({ kind: 'goto', tab: 'tests' }); break;
      case 'select': out.push({ kind: 'goto', tab: 'controller' }); break;
    }
  }
  return out;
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
