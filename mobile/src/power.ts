// SPDX-License-Identifier: GPL-3.0-only
// JS side of the native Power plugin (android/app/src/main/java/com/gamersgeneration/ggxr/PowerPlugin.kt): one battery
// reading per call. Nothing runs in the background and no permission is needed. Sampling happens only between start and stop.
import { registerPlugin } from '@capacitor/core';
import { isNative } from './display-modes';
import { androidBattery, type AndroidBattery } from '../../core/power/readings';
import type { PowerSample } from '../../core/power/run';

export interface NativeBattery extends AndroidBattery {
  /** Screen brightness setting in percent; null when the system does not say. */
  brightness: number | null;
  autoBrightness: boolean;
}
export interface PowerPlugin { readBattery(): Promise<Partial<NativeBattery>> }

const web: PowerPlugin = { async readBattery() { return { present: false }; } };
export const Power: PowerPlugin = isNative() ? registerPlugin<PowerPlugin>('Power') : web;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Checks what came over the bridge; a missing field counts as "not reported", never as zero. */
export function toSample(raw: Partial<NativeBattery>, t: number): PowerSample {
  const br = num(raw.brightness);
  return {
    t,
    battery: androidBattery({ present: raw.present === true, status: num(raw.status) ?? 1, plugged: num(raw.plugged) ?? -1, currentNow: num(raw.currentNow), voltage: num(raw.voltage) }),
    brightness: br !== null && br >= 0 && br <= 100 ? br : null,
    ...(raw.autoBrightness === true ? { autoBrightness: true } : {}),
  };
}

export const SAMPLE_MS = 1000;

/** Reads the battery once a second between start() and stop(). */
export class BatterySampler {
  private run = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly read: () => Promise<Partial<NativeBattery>> = () => Power.readBattery(), private readonly now: () => number = () => Date.now()) {}

  start(onSample: (s: PowerSample) => void, onError: () => void): void {
    this.stop();
    const id = this.run;
    const step = async (): Promise<void> => {
      let s: PowerSample;
      try { s = toSample(await this.read(), this.now()); } catch { if (id === this.run) { this.stop(); onError(); } return; }
      if (id !== this.run) return;
      onSample(s);
      if (id === this.run) this.timer = setTimeout(() => { void step(); }, SAMPLE_MS);
    };
    void step();
  }

  stop(): void { this.run++; clearTimeout(this.timer); this.timer = undefined; }
}
