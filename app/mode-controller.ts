// SPDX-License-Identifier: GPL-3.0-only
// Keep-or-revert state machine of the display mode switch. Pure: the driver (PowerShell), the timers and the UI hooks are
// injected, so the 15 s countdown, the hotkey, quit and window-close paths are unit-tested without a display.
import type { DisplayMode, ModeAnswer, ModeApplyResult, ModeOutcome, ModePrompt } from './shared';
import { sameMode } from './display-modes-logic';

export interface DriverOutcome { ok: boolean; text: string; now: DisplayMode | null }

export interface ModeDriver {
  /** Switch `device` to `to` (CDS_TEST, then dynamic). */
  apply(device: string, to: DisplayMode): Promise<DriverOutcome>;
  /** Restore the saved mode of `device` (NULL DEVMODE). `expect` is the mode we want back; the driver may re-apply it. */
  revert(device: string, expect: DisplayMode): Promise<DriverOutcome>;
}

export interface ModeHooks {
  /** The countdown started (prompt) or ended (null). */
  prompt(displayId: number, p: ModePrompt | null): void;
  outcome(o: ModeOutcome): void;
  /** Number of displays this app has changed (the revert hotkey is registered while this is above 0). */
  changed(count: number): void;
  /** The display's bounds changed (after apply or revert): re-fit the test window. */
  refit(displayId: number): void;
}

export interface ModeClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
}

interface Entry {
  device: string;
  label: string;
  /** Mode before this app first changed the display (what Revert goes back to). */
  original: DisplayMode;
  /** Mode before the change being decided now (for the log). */
  from: DisplayMode;
  to: DisplayMode;
  pending: boolean;
  reverting: boolean;
  timer: unknown;
}

export const COUNTDOWN_SEC = 15;

export class ModeController {
  private entries = new Map<number, Entry>();
  private busy = new Set<number>();

  constructor(private driver: ModeDriver, private hooks: ModeHooks, private clock: ModeClock, private countdownSec = COUNTDOWN_SEC) {}

  isChanged(displayId: number): boolean { return this.entries.has(displayId); }
  isPending(displayId: number): boolean { return !!this.entries.get(displayId)?.pending; }
  original(displayId: number): DisplayMode | undefined { return this.entries.get(displayId)?.original; }
  /** GDI device of a display this app changed (its Electron bounds may lag behind the new mode). */
  device(displayId: number): string | undefined { return this.entries.get(displayId)?.device; }
  hasPending(): boolean { for (const e of this.entries.values()) if (e.pending) return true; return false; }
  changedIds(): number[] { return [...this.entries.keys()]; }

  async apply(displayId: number, device: string, label: string, from: DisplayMode, to: DisplayMode): Promise<ModeApplyResult> {
    if (this.busy.has(displayId) || this.entries.get(displayId)?.pending) return { ok: false, error: 'Answer the "Keep this mode?" question first.' };
    this.busy.add(displayId);
    try {
      let r: DriverOutcome;
      try { r = await this.driver.apply(device, to); } catch (err) { return { ok: false, error: `Could not run the mode change: ${String((err as Error).message ?? err)}` }; }
      if (!r.ok) return { ok: false, error: r.text };
      const prev = this.entries.get(displayId);
      const e: Entry = { device, label, original: prev?.original ?? from, from, to, pending: true, reverting: false, timer: undefined };
      this.entries.set(displayId, e);
      e.timer = this.clock.setTimeout(() => { void this.finish(displayId, 'revert', 'timeout'); }, this.countdownSec * 1000);
      this.hooks.changed(this.entries.size);
      this.hooks.refit(displayId);
      this.hooks.prompt(displayId, { displayId, from, to, deadlineWallMs: this.clock.now() + this.countdownSec * 1000, totalSec: this.countdownSec, label });
      return { ok: true };
    } finally { this.busy.delete(displayId); }
  }

  /** Keep or revert the mode under decision. Ignored when no countdown runs for the display. */
  async answer(displayId: number, answer: ModeAnswer, reason: ModeOutcome['reason'] = answer === 'keep' ? 'keep' : 'revert'): Promise<void> {
    const e = this.entries.get(displayId);
    if (!e || !e.pending || e.reverting) return;
    await this.finish(displayId, answer, reason);
  }

  /** Put one display back (also a mode the user already kept). */
  async revert(displayId: number): Promise<ModeApplyResult> {
    const e = this.entries.get(displayId);
    if (!e) return { ok: false, error: 'This app has not changed this display.' };
    if (e.reverting) return { ok: true };
    return e.pending ? this.finish(displayId, 'revert', 'revert') : this.revertNow(displayId, e);
  }

  /** Revert every changed display (the Ctrl+Shift+F12 hotkey). */
  async revertAll(reason: ModeOutcome['reason']): Promise<void> {
    await Promise.all(this.changedIds().map((id) => {
      const e = this.entries.get(id);
      return e && e.pending ? this.finish(id, 'revert', reason) : e ? this.revertNow(id, e) : undefined;
    }));
  }

  /** Revert only displays whose "Keep this mode?" was never answered (quit, test window closed). */
  async revertPending(reason: ModeOutcome['reason']): Promise<void> {
    await Promise.all(this.changedIds().map((id) => (this.entries.get(id)?.pending ? this.finish(id, 'revert', reason) : undefined)));
  }

  /** The display disappeared: nothing to put back, drop its state. */
  displayGone(displayId: number): void {
    const e = this.entries.get(displayId);
    if (!e) return;
    this.clock.clearTimeout(e.timer);
    this.entries.delete(displayId);
    this.hooks.changed(this.entries.size);
    if (e.pending) {
      this.hooks.prompt(displayId, null);
      this.hooks.outcome({ displayId, from: e.from, to: e.to, kept: false, reason: 'display-lost' });
    }
  }

  private async finish(displayId: number, answer: ModeAnswer, reason: ModeOutcome['reason']): Promise<ModeApplyResult> {
    const e = this.entries.get(displayId);
    if (!e || !e.pending || e.reverting) return { ok: true };
    this.clock.clearTimeout(e.timer);
    e.pending = false;
    if (answer === 'keep') {
      this.hooks.prompt(displayId, null);
      this.hooks.outcome({ displayId, from: e.from, to: e.to, kept: true, reason });
      return { ok: true };
    }
    const r = await this.revertNow(displayId, e);
    this.hooks.outcome({ displayId, from: e.from, to: e.to, kept: false, reason });
    return r;
  }

  private async revertNow(displayId: number, e: Entry): Promise<ModeApplyResult> {
    if (e.reverting) return { ok: true };
    e.reverting = true;
    this.clock.clearTimeout(e.timer);
    let res: ModeApplyResult = { ok: true };
    try {
      const r = await this.driver.revert(e.device, e.original);
      if (!r.ok) res = { ok: false, error: r.text };
      else if (r.now && !sameMode(r.now, e.original)) res = { ok: false, error: `The display is now ${r.now.w}×${r.now.h} @ ${r.now.hz} Hz, not the original mode.` };
    } catch (err) {
      res = { ok: false, error: `Could not revert: ${String((err as Error).message ?? err)}` };
    }
    // Whatever happened, the app no longer tracks this display (a failed revert is reported; Windows settings or a restart fix it).
    this.entries.delete(displayId);
    this.hooks.changed(this.entries.size);
    this.hooks.prompt(displayId, null);
    this.hooks.refit(displayId);
    return res;
  }
}
