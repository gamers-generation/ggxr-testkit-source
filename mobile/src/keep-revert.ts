// SPDX-License-Identifier: GPL-3.0-only
// Keep-or-revert timer for display mode changes (same rule as PLAN P4.8 A1): after a switch the user has N seconds to
// confirm; no answer means revert, so a mode that blacks the screen undoes itself. Pure: timers are injected.

export type KeepRevertOutcome = 'kept' | 'reverted' | 'reverted-by-user' | 'cancelled';

export interface KeepRevertDeps {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  /** Called once a second with the whole seconds left (N, N-1, ..., 1). */
  onTick?(secondsLeft: number): void;
}

export const KEEP_SECONDS = 15;

export class KeepOrRevert {
  private left: number;
  private handle: unknown = null;
  private done = false;
  private resolve!: (o: KeepRevertOutcome) => void;
  /** Resolves once: 'kept' (confirmed), 'reverted' (time ran out), 'reverted-by-user', or 'cancelled' (superseded). */
  readonly result: Promise<KeepRevertOutcome>;

  constructor(private readonly d: KeepRevertDeps, seconds = KEEP_SECONDS) {
    this.left = Math.max(1, Math.floor(seconds));
    this.result = new Promise((r) => { this.resolve = r; });
    this.d.onTick?.(this.left);
    this.schedule();
  }

  private schedule(): void {
    this.handle = this.d.setTimeout(() => {
      if (this.done) return;
      this.left--;
      if (this.left <= 0) { this.finish('reverted'); return; }
      this.d.onTick?.(this.left);
      this.schedule();
    }, 1000);
  }

  private finish(o: KeepRevertOutcome): void {
    if (this.done) return;
    this.done = true;
    if (this.handle !== null) this.d.clearTimeout(this.handle);
    this.handle = null;
    this.resolve(o);
  }

  get secondsLeft(): number { return this.left; }
  get settled(): boolean { return this.done; }
  keep(): void { this.finish('kept'); }
  revertNow(): void { this.finish('reverted-by-user'); }
  cancel(): void { this.finish('cancelled'); }
}

/** True when the outcome means the old mode must be put back. */
export const mustRevert = (o: KeepRevertOutcome): boolean => o === 'reverted' || o === 'reverted-by-user';
