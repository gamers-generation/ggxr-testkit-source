// SPDX-License-Identifier: GPL-3.0-only
// Pure matching of EDID identities to Electron displays.
import type { DisplayIdentity } from '../core/types';

export interface MatchDisplay {
  id: number;
  label: string;
  /** Native pixels (bounds x scaleFactor). */
  pixels: { width: number; height: number };
  internal: boolean;
}

export interface MatchCandidate {
  identity: DisplayIdentity;
  /** Connector is an internal panel (eDP/LVDS). */
  internal: boolean;
}

function nativeMatches(c: MatchCandidate, d: MatchDisplay): boolean {
  const n = c.identity.nativeMode;
  if (!n) return false;
  return (n.width === d.pixels.width && n.height === d.pixels.height) || (n.width === d.pixels.height && n.height === d.pixels.width);
}

function labelMatches(c: MatchCandidate, d: MatchDisplay): boolean {
  const model = c.identity.model?.trim().toLowerCase();
  const label = d.label.trim().toLowerCase();
  if (!model || model.length < 3 || !label) return false;
  return label.includes(model) || model.includes(label);
}

/**
 * Assign EDID identities to displays. Three passes: model name vs label, native resolution, internal flag.
 * A pass only assigns when it is unambiguous (one candidate for the display and that candidate fits only that display).
 * Returns displayId -> identity.
 */
export function matchIdentities(displays: readonly MatchDisplay[], candidates: readonly MatchCandidate[]): Map<number, DisplayIdentity> {
  const out = new Map<number, DisplayIdentity>();
  const usedC = new Set<number>();

  const pass = (fits: (c: MatchCandidate, d: MatchDisplay) => boolean) => {
    const ds = displays.filter((d) => !out.has(d.id));
    const cs = candidates.map((c, i) => ({ c, i })).filter((x) => !usedC.has(x.i));
    const pairs: [MatchDisplay, number][] = [];
    for (const d of ds) {
      const hits = cs.filter((x) => fits(x.c, d));
      if (hits.length !== 1) continue;
      const i = hits[0].i;
      const rivals = ds.filter((d2) => fits(candidates[i], d2));
      if (rivals.length === 1) pairs.push([d, i]);
    }
    for (const [d, i] of pairs) { out.set(d.id, candidates[i].identity); usedC.add(i); }
  };

  pass(labelMatches);
  pass(nativeMatches);
  pass((c, d) => c.internal && d.internal);
  return out;
}
