// SPDX-License-Identifier: GPL-3.0-only
// Estimated power: the measurement state machine. One step for whole-device power, two guided steps (glasses unplugged,
// then plugged in) for the added draw. Driven only by samples, so both platforms and the tests use it the same way. Pure.
import { BATTERY_TEXT, type BatteryReading } from './readings';
import { BATTERY_MARGIN, MIN_UPDATES, difference, summarise, type Sample, type Summary } from './stats';
import type { AddedDraw, BatteryPower, PowerPlatform, StepStats } from './data';

export interface RunDisplay { id: string; name: string; /** e.g. "1920x1080@60" */ mode: string }

export interface PowerSample {
  /** ms */
  t: number;
  battery: BatteryReading;
  /** Built-in screen brightness in percent, null when the system does not say. */
  brightness: number | null;
  autoBrightness?: boolean;
}

export interface RunTiming { settleSec: number; measureSec: number; /** A longer silence means sleep or a paused app. */ maxGapSec: number }
export const ADDED_TIMING: RunTiming = { settleSec: 45, measureSec: 90, maxGapSec: 12 };
export const DEVICE_TIMING: RunTiming = { settleSec: 15, measureSec: 90, maxGapSec: 12 };

export type RunPhase = 'settle' | 'measure' | 'swap' | 'done' | 'failed';

export const RUN_TEXT = {
  plugged: 'The charger was connected during the measurement, so it stopped. Unplug it and start again.',
  brightness: 'The screen brightness changed, so the measurement stopped. Keep it fixed and start again.',
  displays: 'A display was connected or disconnected during the measurement, so it stopped. Start again.',
  gap: 'The measurement was interrupted (sleep, or the app was in the background). Start again.',
  units: 'Not available: the battery changed the unit it reports in, so the readings cannot be trusted.',
  unreadable: 'Not available: the battery gave too few usable readings.',
  negative: 'The draw went down with the glasses connected, so the conditions changed between the steps. Repeat the measurement.',
  noNew: 'No new display found yet. Plug in the glasses and set Windows or the phone to extend, not duplicate, if they do not show up. If they were already connected in step 1, start again.',
  several: 'More than one new display is connected. Leave only the glasses plugged in.',
  missing: 'A display from step 1 is no longer connected. Connect it again, or start again.',
} as const;
export const WARN_TEXT = {
  brightness: 'Screen brightness could not be checked',
  auto: 'Automatic brightness was on',
  mode: 'The resolution or refresh rate of the host screen changed between the steps',
} as const;

const step = (s: Summary): StepStats => ({ watts: s.mean, plusMinus: s.plusMinus, updates: s.updates, seconds: s.seconds });

export class PowerRun {
  phase: RunPhase = 'settle';
  step: 1 | 2 = 1;
  /** Why it failed. */
  message = '';
  result: BatteryPower | AddedDraw | null = null;
  /** The display that appeared for step 2. */
  glasses: RunDisplay | null = null;
  readonly warnings = new Set<string>();
  readonly timing: RunTiming;

  private phaseAt: number | null = null;
  private lastT: number | null = null;
  private samples: Sample[] = [];
  private bad = 0;
  private unit: string | undefined;
  private brightness: number | null = null;
  private brightnessSeen = true;
  private first: Summary | null = null;
  private base: RunDisplay[];

  constructor(readonly kind: 'battery' | 'added-draw', private readonly platform: PowerPlatform, readonly pattern: string, displays: readonly RunDisplay[], timing?: RunTiming) {
    this.timing = timing ?? (kind === 'battery' ? DEVICE_TIMING : ADDED_TIMING);
    this.base = [...displays];
  }

  get active(): boolean { return this.phase === 'settle' || this.phase === 'measure'; }
  /** Seconds left in the current step, settling included. */
  secondsLeft(): number {
    const { settleSec, measureSec } = this.timing;
    const done = this.phaseAt === null || this.lastT === null ? 0 : (this.lastT - this.phaseAt) / 1000;
    return Math.max(0, Math.ceil((this.phase === 'settle' ? settleSec + measureSec : measureSec) - done));
  }

  fail(message: string): void { if (this.phase !== 'done') { this.phase = 'failed'; this.message = message; this.result = null; } }

  tick(s: PowerSample, displays: readonly RunDisplay[]): void {
    if (!this.active) return;
    if (this.lastT !== null && (s.t < this.lastT || s.t - this.lastT > this.timing.maxGapSec * 1000)) { this.fail(RUN_TEXT.gap); return; }
    const started = this.lastT !== null || this.step === 2;
    this.lastT = s.t;
    this.phaseAt ??= s.t;

    if (!this.displaysHold(displays)) { this.fail(RUN_TEXT.displays); return; }
    if (s.brightness === null) this.brightnessSeen = false;
    else if (this.brightness === null) this.brightness = s.brightness;
    else if (Math.abs(s.brightness - this.brightness) > 1) { this.fail(RUN_TEXT.brightness); return; }
    if (s.autoBrightness) this.warnings.add(WARN_TEXT.auto);

    const b = s.battery;
    let usable = false;
    switch (b.state) {
      case 'ok':
        if (b.watts !== undefined && b.key !== undefined) {
          if (b.unit) { if (this.unit && this.unit !== b.unit) { this.fail(RUN_TEXT.units); return; } this.unit = b.unit; }
          usable = true;
        }
        break;
      case 'charging': case 'ac': this.fail(started ? RUN_TEXT.plugged : `${BATTERY_TEXT[b.state]}.`); return;
      case 'no-battery': case 'relative': case 'unsupported': this.fail(`${BATTERY_TEXT[b.state]}.`); return;
      default: break; // a single missing or impossible reading is skipped; too many end the run below
    }

    if (this.phase === 'settle') {
      if (s.t - this.phaseAt < this.timing.settleSec * 1000) return;
      this.phase = 'measure';
      this.phaseAt = s.t;
    }
    if (usable) this.samples.push({ t: s.t, w: b.watts as number, key: b.key as string }); else this.bad++;
    if (s.t - this.phaseAt >= this.timing.measureSec * 1000) this.finishStep();
  }

  /** Why step 2 cannot start yet, or null when exactly one new display is connected. */
  secondStepProblem(displays: readonly RunDisplay[]): string | null {
    if (!this.base.every((b) => displays.some((d) => d.id === b.id))) return RUN_TEXT.missing;
    const n = displays.filter((d) => !this.base.some((b) => b.id === d.id)).length;
    return n === 0 ? RUN_TEXT.noNew : n > 1 ? RUN_TEXT.several : null;
  }

  beginSecond(displays: readonly RunDisplay[]): boolean {
    if (this.phase !== 'swap' || this.secondStepProblem(displays)) return false;
    this.glasses = displays.find((d) => !this.base.some((b) => b.id === d.id)) ?? null;
    this.step = 2;
    this.phase = 'settle';
    this.phaseAt = null;
    this.lastT = null;
    this.samples = [];
    this.bad = 0;
    return true;
  }

  private displaysHold(now: readonly RunDisplay[]): boolean {
    const want = this.glasses ? [...this.base, this.glasses] : this.base;
    if (now.length !== want.length || !want.every((w) => now.some((d) => d.id === w.id))) return false;
    if (this.base.some((b) => now.find((d) => d.id === b.id)?.mode !== b.mode)) this.warnings.add(WARN_TEXT.mode);
    return true;
  }

  private finishStep(): void {
    const sum = summarise(this.samples, BATTERY_MARGIN);
    if (!sum || this.samples.length < this.bad) { this.fail(RUN_TEXT.unreadable); return; }
    if (sum.updates < MIN_UPDATES) {
      this.fail(`Not available: the battery gave only ${sum.updates} separate reading${sum.updates === 1 ? '' : 's'} in ${this.timing.measureSec} s, too few for a reliable number.`);
      return;
    }
    if (this.kind === 'battery') {
      this.result = { source: 'battery', platform: this.platform, ...step(sum) };
      this.phase = 'done';
      return;
    }
    if (!this.first) { this.first = sum; this.phase = 'swap'; return; }
    if (!this.brightnessSeen) this.warnings.add(WARN_TEXT.brightness);
    const d = difference(this.first, sum);
    if (d.outcome === 'negative') { this.fail(RUN_TEXT.negative); return; }
    this.result = {
      source: 'added-draw', platform: this.platform, outcome: d.outcome, ...(d.outcome === 'value' ? { watts: d.watts } : {}), plusMinus: d.plusMinus,
      without: step(this.first), with: step(sum), pattern: this.pattern, warnings: [...this.warnings],
    };
    this.phase = 'done';
  }
}
