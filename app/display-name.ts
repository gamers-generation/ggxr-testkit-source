// SPDX-License-Identifier: GPL-3.0-only
// Pure helpers for naming displays in the UI.
import type { DisplayIdentity } from '../core/types';

/** "<makerName or code> <model> (<productCode>)", falling back to the Electron label. */
export function pickerName(label: string, id?: DisplayIdentity): string {
  if (!id || (!id.model && !id.productCode)) return label;
  const maker = id.makerName ?? id.makerCode ?? '';
  const parts = [maker, id.model ?? ''].filter(Boolean);
  // Avoid "VITURE VITURE Beast".
  if (maker && id.model && id.model.toLowerCase().startsWith(maker.toLowerCase())) parts.shift();
  const name = parts.join(' ').trim();
  const code = id.productCode ? `(${id.productCode})` : '';
  const out = [name, code].filter(Boolean).join(' ');
  return out || label;
}

/** Formats as: 34 × 20 cm (13.4 × 7.9 in, 15.6" diag) */
export function formatReportedSize(s: { w: number; h: number }): string {
  const inch = (cm: number) => (cm / 2.54).toFixed(1);
  const diag = Math.hypot(s.w, s.h) / 2.54;
  return `${s.w} × ${s.h} cm (${inch(s.w)} × ${inch(s.h)} in, ${diag.toFixed(1)}" diag)`;
}

/** "<maker> <model>" without the product code and without repeating the maker (device names, report titles). */
export function friendlyName(label: string, id?: DisplayIdentity): string {
  if (!id?.model) return label;
  const maker = id.makerName ?? id.makerCode ?? '';
  if (!maker || id.model.toLowerCase().startsWith(maker.toLowerCase())) return id.model;
  return `${maker} ${id.model}`;
}
