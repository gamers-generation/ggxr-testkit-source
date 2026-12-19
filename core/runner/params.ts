// SPDX-License-Identifier: GPL-3.0-only
import type { ParamSpec } from '../types';

/** Default value of every param declared in a manifest. */
export function defaultParams(specs: readonly ParamSpec[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of specs ?? []) out[s.key] = s.default;
  return out;
}
