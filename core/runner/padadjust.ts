// SPDX-License-Identifier: GPL-3.0-only
// Right-stick "adjust the focused value": pure helpers over ParamSpec (test window) and plain numbers (panel controls).
import type { ParamSpec } from '../types';

const round = (v: number, step: number): number => {
  const d = Math.max(0, Math.min(6, Math.ceil(-Math.log10(step || 1)) + 1));
  return Number(v.toFixed(d));
};

/** Params a stick can change (number, select, boolean). Colour and text are left to the panel. */
export const adjustable = (specs: readonly ParamSpec[] | undefined): ParamSpec[] =>
  (specs ?? []).filter((s) => s.type === 'number' || s.type === 'select' || s.type === 'boolean');

/** Step a number by `steps` increments, clamped. Default step: 1% of the range, or 1 without a range. */
export function adjustNumber(v: number, steps: number, min?: number, max?: number, step?: number): number {
  const st = step && step > 0 ? step : min !== undefined && max !== undefined && max > min ? (max - min) / 100 : 1;
  let out = v + steps * st;
  if (min !== undefined) out = Math.max(min, out);
  if (max !== undefined) out = Math.min(max, out);
  return round(out, st);
}

/** Move an option index by `steps`, clamped (a select does not wrap, so a long hold stops at the end). */
export const adjustIndex = (i: number, steps: number, len: number): number => (len <= 0 ? 0 : Math.min(len - 1, Math.max(0, i + steps)));

/** New value for a param after `steps` stick steps (positive = up / increase). Unchanged for unsupported types. */
export function adjustParam(spec: ParamSpec, value: unknown, steps: number): unknown {
  if (steps === 0) return value;
  switch (spec.type) {
    case 'number': return adjustNumber(typeof value === 'number' ? value : spec.default, steps, spec.min, spec.max, spec.step);
    case 'boolean': return steps > 0;                // up = on, down = off
    case 'select': {
      const i = Math.max(0, spec.options.findIndex((o) => o.value === value));
      return spec.options[adjustIndex(i, steps, spec.options.length)]?.value ?? value;
    }
    default: return value;
  }
}

export function describeParam(spec: ParamSpec, value: unknown): string {
  if (spec.type === 'select') return `${spec.label}: ${spec.options.find((o) => o.value === value)?.label ?? String(value)}`;
  if (spec.type === 'boolean') return `${spec.label}: ${value ? 'on' : 'off'}`;
  return `${spec.label}: ${String(value)}`;
}

/** Focus index moved by delta, wrapping. */
export const wrapIndex = (i: number, delta: number, len: number): number => (len <= 0 ? 0 : (((i + delta) % len) + len) % len);
