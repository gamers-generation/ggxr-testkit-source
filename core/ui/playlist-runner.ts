// SPDX-License-Identifier: GPL-3.0-only
// Playlist runner (P4): steps one synced run at a time. Pure state machine: the panel supplies the start function
// (lanSyncRun, which also works without peers), a wall clock and timers.
import type { Playlist, SyncRun } from '../types';
import { slateTotalMs } from '../runner/overlay';
import { buildSyncRun, stepTitle } from './playlist';

export interface StartedRun {
  /** Scheduled start (reveal) of the run in this machine's wall clock, ms. */
  startAtWallMs: number;
  /** This machine's own reveal time, when known. */
  revealWallMs?: number;
  errorMs?: number;
  spreadMs?: number;
}

export interface StepLog {
  index: number;
  testId: string;
  label: string;
  startAtWallMs: number;
  revealWallMs?: number;
  errorMs?: number;
  spreadMs?: number;
}

export interface RunnerState {
  playlistId: string | null;
  title: string;
  running: boolean;
  finished: boolean;
  /** 0-based index of the current step (-1 before the first starts). */
  index: number;
  total: number;
  /** True between asking for a step and its reveal. */
  starting: boolean;
  stepLabel: string;
  /** Wall time the step's own test starts (after the slate); null while starting or when the step waits for Next. */
  testStartWallMs: number | null;
  /** Wall time the step ends; null for "wait for next". */
  endsAtWallMs: number | null;
  error: string | null;
}

export interface RunnerDeps {
  start(run: SyncRun): Promise<StartedRun | null>;
  /** Stop the synced run everywhere and close the local test window. */
  stop(): void;
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  nextRunId(): string;
  titleOf(testId: string, view?: string): string;
  fallbackDeviceLabel?(): string;
  onChange(s: RunnerState): void;
  onStepStarted?(l: StepLog): void;
}

const idleState = (): RunnerState => ({
  playlistId: null, title: '', running: false, finished: false, index: -1, total: 0, starting: false,
  stepLabel: '', testStartWallMs: null, endsAtWallMs: null, error: null,
});

export class PlaylistRunner {
  private pl: Playlist | null = null;
  private token = 0;
  private timer: unknown = null;
  private st: RunnerState = idleState();
  readonly log: StepLog[] = [];

  constructor(private readonly d: RunnerDeps) {}

  get state(): RunnerState { return this.st; }

  private set(p: Partial<RunnerState>): void {
    this.st = { ...this.st, ...p };
    this.d.onChange(this.st);
  }

  private clear(): void {
    if (this.timer !== null) this.d.clearTimeout(this.timer);
    this.timer = null;
  }

  start(pl: Playlist): void {
    this.clear();
    this.token++;
    this.log.length = 0;
    this.pl = pl;
    this.st = { ...idleState(), playlistId: pl.id, title: pl.title, running: true, total: pl.steps.length };
    if (pl.steps.length === 0) { this.set({ running: false, finished: true, error: 'The playlist has no steps' }); return; }
    void this.goto(0);
  }

  /** Stop at once; the test window is closed. */
  stop(): void {
    if (!this.st.running && !this.st.starting) return;
    this.token++;
    this.clear();
    this.d.stop();
    this.set({ running: false, starting: false, testStartWallMs: null, endsAtWallMs: null });
  }

  next(): void {
    if (!this.pl || !this.st.running) return;
    void this.goto(this.st.index + 1);
  }

  previous(): void {
    if (!this.pl || !this.st.running) return;
    void this.goto(Math.max(0, this.st.index - 1));
  }

  /** The test window closed (Esc): that ends the run without trying to close it again. */
  windowClosed(): void {
    if (!this.st.running) return;
    this.token++;
    this.clear();
    this.set({ running: false, starting: false, testStartWallMs: null, endsAtWallMs: null });
  }

  private finish(): void {
    this.clear();
    this.d.stop();
    this.set({ running: false, finished: true, starting: false, testStartWallMs: null, endsAtWallMs: null, index: this.pl ? this.pl.steps.length - 1 : -1 });
  }

  private async goto(i: number): Promise<void> {
    const pl = this.pl;
    if (!pl) return;
    this.clear();
    const t = ++this.token;
    if (i >= pl.steps.length) { this.finish(); return; }
    const step = pl.steps[i];
    const label = stepTitle(step, this.d.titleOf);
    this.set({ index: i, starting: true, stepLabel: label, testStartWallMs: null, endsAtWallMs: null, error: null });
    const run = buildSyncRun(pl, i, { runId: this.d.nextRunId(), titleOf: this.d.titleOf, fallbackDeviceLabel: this.d.fallbackDeviceLabel?.() });
    let res: StartedRun | null = null;
    try { res = await this.d.start(run); } catch (err) {
      if (t !== this.token) return;
      this.set({ running: false, starting: false, error: `Could not start "${label}": ${String(err)}` });
      return;
    }
    if (t !== this.token) return; // stopped or moved on while starting
    const startAt = res?.startAtWallMs ?? this.d.now();
    const testStart = startAt + slateTotalMs(run.slate);
    const entry: StepLog = {
      index: i, testId: step.testId, label, startAtWallMs: startAt,
      ...(res?.revealWallMs !== undefined ? { revealWallMs: res.revealWallMs } : {}),
      ...(res?.errorMs !== undefined ? { errorMs: res.errorMs } : {}),
      ...(res?.spreadMs !== undefined ? { spreadMs: res.spreadMs } : {}),
    };
    this.log.push(entry);
    this.d.onStepStarted?.(entry);
    const ends = step.durationSec > 0 ? testStart + step.durationSec * 1000 : null;
    this.set({ starting: false, testStartWallMs: testStart, endsAtWallMs: ends });
    if (ends !== null) {
      this.timer = this.d.setTimeout(() => { this.timer = null; void this.goto(i + 1); }, Math.max(0, ends - this.d.now()));
    }
  }
}

/** Seconds left in the current step (0 when waiting for Next or before the step started), for the remote and the panel. */
export function remainingSec(s: RunnerState, now: number): number | undefined {
  if (!s.running || s.endsAtWallMs === null) return undefined;
  return Math.max(0, Math.round((s.endsAtWallMs - now) / 1000));
}
