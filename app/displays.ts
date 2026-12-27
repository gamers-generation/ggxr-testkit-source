// SPDX-License-Identifier: GPL-3.0-only
// Pure display helpers (no electron runtime import so they are unit-testable).
import type { Display } from 'electron';
import type { DisplayIdentity } from '../core/types';
import type { DisplayDescriptor } from './shared';

/**
 * Default test display: a connected known XR-glasses display, else the first non-primary display,
 * else the primary. Returns null for an empty list.
 */
export function pickDefaultDisplay<T extends { id: number; identity?: Pick<DisplayIdentity, 'isKnownXrGlasses'> }>(
  displays: readonly T[],
  primaryId: number,
): number | null {
  if (displays.length === 0) return null;
  const glasses = displays.find((d) => d.identity?.isKnownXrGlasses);
  if (glasses) return glasses.id;
  const other = displays.find((d) => d.id !== primaryId);
  if (other) return other.id;
  const primary = displays.find((d) => d.id === primaryId);
  return (primary ?? displays[0]).id;
}

export function describeDisplay(d: Display, index: number, primaryId: number, identity?: DisplayIdentity): DisplayDescriptor {
  const sf = d.scaleFactor || 1;
  const desc: DisplayDescriptor = {
    id: d.id,
    label: d.label && d.label.trim() ? d.label.trim() : `Display ${index + 1}`,
    bounds: { ...d.bounds },
    pixels: { width: Math.round(d.bounds.width * sf), height: Math.round(d.bounds.height * sf) },
    scaleFactor: sf,
    refreshRate: d.displayFrequency || 0,
    colorDepth: d.colorDepth,
    internal: !!d.internal,
    primary: d.id === primaryId,
    rotation: d.rotation,
  };
  if (d.touchSupport === 'available') desc.touch = true;
  else if (d.touchSupport === 'unavailable') desc.touch = false;
  if (identity) desc.identity = identity;
  return desc;
}
