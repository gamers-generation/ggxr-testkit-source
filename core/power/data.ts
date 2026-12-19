// SPDX-License-Identifier: GPL-3.0-only
// Estimated power: what is saved on a scorecard (entries of kind 'power'), its validation and its wording. Pure.
import type { DeviceScorecard, ValueClass } from '../types';

export type PowerPlatform = 'windows' | 'android';
export interface StepStats { watts: number; plusMinus: number; updates: number; seconds: number }

/** Whole-device power on battery. */
export interface BatteryPower extends StepStats { source: 'battery'; platform: PowerPlatform }
/** One graphics card, from the driver's own sensor. */
export interface GpuPower extends StepStats { source: 'gpu'; platform: PowerPlatform; gpu: string }
/** The guided two-step measurement. `watts` is missing when the difference was too small to measure. */
export interface AddedDraw {
  source: 'added-draw';
  platform: PowerPlatform;
  outcome: 'value' | 'too-small';
  watts?: number;
  plusMinus: number;
  without: StepStats;
  with: StepStats;
  pattern: string;
  /** Conditions that could not be checked. */
  warnings: string[];
}
/** Typed in from a USB-C power meter. Never mixed with the estimates. */
export interface MeterPower { source: 'meter'; watts: number }
export type PowerData = BatteryPower | GpuPower | AddedDraw | MeterPower;
export type PowerSource = PowerData['source'];

export const POWER_LABEL: Record<PowerSource, string> = {
  battery: 'Device power, on battery',
  gpu: 'GPU power',
  'added-draw': 'Estimated added draw',
  meter: 'Measured with a meter',
};
export const TOO_SMALL = 'too small to measure';
export const ADDED_DRAW_NOTE = "Estimated added draw includes extra GPU and output work in the host. It is not the glasses' exact consumption.";
export const SERIES_CELL_NOTE = 'Phones with two battery cells in series may report half the real power.';
/** Highest meter reading accepted (USB-C tops out at 240 W). */
export const METER_MAX_W = 240;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isW = (v: unknown, max = 1500): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max;
const isStep = (v: unknown): boolean => isObj(v) && isW(v.watts) && isW(v.plusMinus);

/** True when a saved or imported entry's data is usable. Extra keys (the day tag) are allowed. */
export function isPowerData(v: unknown): v is PowerData {
  if (!isObj(v)) return false;
  const platform = v.platform === 'windows' || v.platform === 'android';
  switch (v.source) {
    case 'meter': return isW(v.watts, METER_MAX_W);
    case 'battery': return platform && isStep(v);
    case 'gpu': return platform && isStep(v) && typeof v.gpu === 'string';
    case 'added-draw':
      return platform && isW(v.plusMinus) && isStep(v.without) && isStep(v.with) && typeof v.pattern === 'string'
        && Array.isArray(v.warnings) && v.warnings.every((w) => typeof w === 'string')
        && (v.outcome === 'value' ? isW(v.watts) : v.outcome === 'too-small' && v.watts === undefined);
    default: return false;
  }
}

/** A meter is an instrument; everything the app works out from sensors is an estimate. */
export const classOfPower = (d: Record<string, unknown>): ValueClass => (d.source === 'meter' ? 'measured' : 'estimated');

/** "8.4 ± 0.3 W". The uncertainty is rounded up, never down. */
export const wattsText = (w: number, pm?: number): string =>
  `${w.toFixed(1)}${pm === undefined ? '' : ` ± ${(Math.ceil(pm * 10 - 1e-6) / 10).toFixed(1)}`} W`;

export function powerValue(d: PowerData): string {
  if (d.source === 'meter') return wattsText(d.watts);
  if (d.source === 'added-draw') return d.watts === undefined ? TOO_SMALL : wattsText(d.watts, d.plusMinus);
  return wattsText(d.watts, d.plusMinus);
}

export function powerSummary(d: PowerData): string {
  const base = `${POWER_LABEL[d.source]}: ${powerValue(d)}`;
  switch (d.source) {
    case 'gpu': return `${base}, ${d.gpu}`;
    case 'added-draw': return `${base}, includes extra work in the host${d.warnings.length ? `. ${d.warnings.join('. ')}` : ''}`;
    default: return base;
  }
}

/** The newest entry of each kind on a card. */
export interface PowerLatest { battery?: BatteryPower; gpu?: GpuPower; addedDraw?: AddedDraw; meter?: MeterPower; at: Partial<Record<PowerSource, string>> }

export function powerLatest(card: Pick<DeviceScorecard, 'entries'>): PowerLatest | undefined {
  const out: PowerLatest = { at: {} };
  for (const e of [...card.entries].sort((a, b) => a.at.localeCompare(b.at))) {
    if (e.kind !== 'power' || !isPowerData(e.data)) continue;
    const d = e.data;
    out.at[d.source] = e.at;
    if (d.source === 'battery') out.battery = d;
    else if (d.source === 'gpu') out.gpu = d;
    else if (d.source === 'added-draw') out.addedDraw = d;
    else out.meter = d;
  }
  return Object.keys(out.at).length ? out : undefined;
}

export const powerList = (p: PowerLatest | undefined): PowerData[] => (p ? [p.battery, p.gpu, p.addedDraw, p.meter].filter((x): x is NonNullable<typeof x> => !!x) : []);

/** What has to be said next to these values wherever they are shown. */
export function powerNotes(list: readonly PowerData[]): string[] {
  const out: string[] = [];
  if (list.some((d) => d.source === 'added-draw')) out.push(ADDED_DRAW_NOTE);
  if (list.some((d) => d.source !== 'meter' && d.platform === 'android')) out.push(SERIES_CELL_NOTE);
  return out;
}

/** The section of a saved report. */
export interface PowerReport { rows: { label: string; value: string; cls: ValueClass; detail: string; at: string }[]; notes: string[] }

export function powerReport(p: PowerLatest | undefined): PowerReport {
  const list = powerList(p);
  return {
    rows: list.map((d) => ({ label: POWER_LABEL[d.source], value: powerValue(d), cls: classOfPower({ ...d }), detail: d.source === 'gpu' ? d.gpu : d.source === 'added-draw' ? d.warnings.join('. ') : '', at: p?.at[d.source] ?? '' })),
    notes: powerNotes(list),
  };
}

// ---- the toggle: power entries live apart from the scorecard, so the scorecard file never mentions them ----------------

/** Splits cards into everything else and the power entries (only cards that have some). */
export function splitPower(cards: readonly DeviceScorecard[]): { cards: DeviceScorecard[]; power: DeviceScorecard[] } {
  const has = (c: DeviceScorecard): boolean => c.entries.some((e) => e.kind === 'power');
  return {
    cards: cards.map((c) => (has(c) ? { ...c, entries: c.entries.filter((e) => e.kind !== 'power') } : c)),
    power: cards.filter(has).map(({ claimed: _c, ...c }) => ({ ...c, entries: c.entries.filter((e) => e.kind === 'power') })),
  };
}

export const withoutPower = (cards: readonly DeviceScorecard[]): DeviceScorecard[] => splitPower(cards).cards;
