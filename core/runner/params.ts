// SPDX-License-Identifier: GPL-3.0-only
// Pure helpers over ParamSpecs: defaults, which settings are shown, and what differs from the default.
import type { ParamSpec } from '../types';

/** Default value of every param declared in a manifest (actions hold no value). */
export function defaultParams(specs: readonly ParamSpec[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of specs ?? []) if (s.type !== 'action') out[s.key] = s.default;
  return out;
}

const valueOf = (spec: ParamSpec, values: Record<string, unknown>): unknown =>
  spec.type === 'action' ? undefined : (values[spec.key] ?? spec.default);

/** A setting without `showIf` is always shown. One with it is shown while the other setting is shown and has that value. */
export function isShown(spec: ParamSpec, specs: readonly ParamSpec[], values: Record<string, unknown>): boolean {
  const c = spec.showIf;
  if (!c) return true;
  const other = specs.find((s) => s.key === c.key);
  if (other && (other === spec || !isShown(other, specs, values))) return false;
  const v = other ? valueOf(other, values) : values[c.key];
  return Array.isArray(c.equals) ? c.equals.includes(v) : v === c.equals;
}

export const shownParams = (specs: readonly ParamSpec[] | undefined, values: Record<string, unknown>): ParamSpec[] =>
  (specs ?? []).filter((s) => isShown(s, specs ?? [], values));

const same = (a: unknown, b: unknown): boolean =>
  typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : a === b;

/** The "More options" row: how many settings it holds right now, and whether any of them differs from its default. */
export function moreState(specs: readonly ParamSpec[], values: Record<string, unknown>, defaults: Record<string, unknown> = defaultParams(specs)): { count: number; changed: boolean } {
  const list = shownParams(specs, values).filter((s) => s.advanced);
  return { count: list.length, changed: list.some((s) => s.type !== 'action' && !same(values[s.key] ?? defaults[s.key], defaults[s.key])) };
}

/** "Reset": put every setting back to its default. Returns the keys that changed. */
export function resetParams(specs: readonly ParamSpec[], values: Record<string, unknown>, defaults: Record<string, unknown> = defaultParams(specs)): string[] {
  const changed: string[] = [];
  for (const s of specs) {
    if (s.type === 'action' || same(values[s.key] ?? defaults[s.key], defaults[s.key])) continue;
    values[s.key] = defaults[s.key];
    changed.push(s.key);
  }
  return changed;
}
