// SPDX-License-Identifier: GPL-3.0-only
// Estimated power: turns the raw battery and GPU sensor values of Windows and Android into watts, or into a plain reason
// why there is no number. Pure (no DOM, no Electron, no Capacitor). When in doubt a reading is refused, never guessed.

export type BatteryState =
  | 'ok' | 'charging' | 'ac' | 'no-battery' | 'relative' | 'not-reported' | 'implausible' | 'unsupported';

export interface BatteryReading {
  state: BatteryState;
  /** Discharge power in W, only when state is 'ok'. */
  watts?: number;
  /** The raw sensor value: the same key twice in a row means the gauge repeated itself. */
  key?: string;
  /** Android: the unit the current was read as. It must not change during a measurement. */
  unit?: 'uA' | 'mA';
}

export const BATTERY_TEXT: Record<Exclude<BatteryState, 'ok'>, string> = {
  charging: 'Charging. Unplug the charger to measure device power',
  ac: 'On mains power. Unplug the charger to measure device power',
  'no-battery': 'Not available: this device has no battery',
  relative: 'Not available: this battery does not report its power in watts',
  'not-reported': 'Not available: the battery does not report its discharge rate',
  implausible: 'Not available: the battery reports a value that cannot be right, or in an unknown unit',
  unsupported: 'Not available on this system',
};

// ---- Windows: SYSTEM_BATTERY_STATE (CallNtPowerInformation) ----------------------------------------------------------

export interface WindowsBattery {
  present: boolean;
  acOnline: boolean;
  charging: boolean;
  discharging: boolean;
  /** mWh, or percent when the battery reports relative units. */
  maxCapacity: number;
  /** mW, negative while discharging. May arrive as an unsigned DWORD. */
  rate: number;
  /** BATTERY_CAPACITY_RELATIVE was set on any battery. */
  relative: boolean;
}

const UNKNOWN_RATE = -0x80000000;
const UNKNOWN_CAPACITY = 0xffffffff;
/** A battery that reports percent has a "capacity" of 100; the smallest real device battery is several thousand mWh. */
const MIN_CAPACITY_MWH = 1000;
const WINDOWS_W: readonly [number, number] = [0.5, 300];

export function windowsBattery(r: WindowsBattery): BatteryReading {
  if (!r.present) return { state: 'no-battery' };
  if (r.charging) return { state: 'charging' };
  if (r.acOnline) return { state: 'ac' };
  const cap = r.maxCapacity >>> 0;
  if (r.relative || cap <= MIN_CAPACITY_MWH || cap === UNKNOWN_CAPACITY) return { state: 'relative' };
  const rate = r.rate | 0; // DWORD -> signed
  // Off the charger a positive rate contradicts the charging state, so it counts as not reported.
  if (!Number.isFinite(r.rate) || rate === UNKNOWN_RATE || rate >= 0) return { state: 'not-reported' };
  const watts = -rate / 1000;
  if (watts < WINDOWS_W[0] || watts > WINDOWS_W[1]) return { state: 'implausible' };
  return { state: 'ok', watts, key: String(rate) };
}

// ---- Android: BatteryManager -----------------------------------------------------------------------------------------

export interface AndroidBattery {
  present: boolean;
  /** BatteryManager.BATTERY_STATUS_*: 1 unknown, 2 charging, 3 discharging, 4 not charging, 5 full. */
  status: number;
  /** EXTRA_PLUGGED: 0 = on battery. */
  plugged: number;
  /** BATTERY_PROPERTY_CURRENT_NOW as the phone reports it: µA by the rules, mA on some phones, either sign. */
  currentNow: number | null;
  /** EXTRA_VOLTAGE: normally mV, V or µV on some phones. */
  voltage: number | null;
}

const ANDROID_W: readonly [number, number] = [0.3, 30];

/** Battery voltage in V from mV, µV or V; null when it fits none of them. */
export function androidVolts(v: number | null): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  for (const div of [1000, 1e6, 1]) { const x = v / div; if (x >= 2.5 && x <= 20) return x; }
  return null;
}

/** The charging state decides the direction; the sign of the current is ignored because makers disagree on it. */
export function androidBattery(r: AndroidBattery): BatteryReading {
  if (!r.present) return { state: 'no-battery' };
  if (r.status === 2) return { state: 'charging' };
  if (r.plugged !== 0) return { state: 'ac' };
  if (r.status !== 3 && r.status !== 4 && r.status !== 5) return { state: 'not-reported' };
  const c = r.currentNow;
  // Integer.MIN_VALUE and Long.MIN_VALUE are Android's "not supported" values.
  if (c === null || !Number.isFinite(c) || c === 0 || c <= -0x80000000) return { state: 'not-reported' };
  const volts = androidVolts(r.voltage);
  if (volts === null) return { state: 'implausible' };
  const fits = (amps: number): boolean => amps * volts >= ANDROID_W[0] && amps * volts <= ANDROID_W[1];
  const micro = Math.abs(c) / 1e6;
  const milli = Math.abs(c) / 1e3;
  // The two units are a factor 1000 apart and the accepted range is a factor 100 wide, so at most one can fit.
  if (fits(micro)) return { state: 'ok', watts: micro * volts, key: String(c), unit: 'uA' };
  if (fits(milli)) return { state: 'ok', watts: milli * volts, key: String(c), unit: 'mA' };
  return { state: 'implausible' };
}

// ---- NVIDIA: nvidia-smi --query-gpu=index,name,power.draw --format=csv,noheader,nounits ------------------------------

export interface GpuLine { index: number; name: string; watts: number | null }

/** One line of nvidia-smi output; watts is null for [N/A], [Not Supported] and values that cannot be right. */
export function parseNvidiaLine(line: string): GpuLine | null {
  const m = /^\s*(\d+)\s*,\s*(.+?)\s*,\s*([^,]*?)\s*$/.exec(line);
  if (!m) return null;
  const w = /^\d+(\.\d+)?$/.test(m[3]) ? Number(m[3]) : NaN;
  return { index: Number(m[1]), name: m[2].slice(0, 80), watts: w > 0 && w <= 1500 ? w : null };
}
