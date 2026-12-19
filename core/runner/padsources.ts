// SPDX-License-Identifier: GPL-3.0-only
// Extra controller sources next to navigator.getGamepads() (the Android shell registers one that feeds pads whose input
// only reaches the app as KeyEvent / MotionEvent). Pure helpers: dedupe a pad that shows up in both, merge several pads.
import type { PadSnapshot } from './gamepad';

export type PadLike = { id?: string; mapping?: string; buttons: ArrayLike<{ pressed: boolean }>; axes: ArrayLike<number> } | null;

export interface PadSource {
  /** Current pads, as standard-mapping Gamepad look-alikes. Called once per poll (a source may latch short taps until read). */
  pads(): PadLike[];
  /** How many pads, without reading them (pads() may consume latched taps). */
  padCount(): number;
  /** Called when a pad connects, disconnects or the list otherwise changes (not for every button). */
  onChange(cb: () => void): () => void;
}

const sources = new Set<PadSource>();
const listeners = new Set<() => void>();
const fire = (): void => { for (const l of [...listeners]) l(); };

export function registerPadSource(s: PadSource): () => void {
  sources.add(s);
  const off = s.onChange(fire);
  fire();
  return () => { sources.delete(s); off(); fire(); };
}
export const extraPads = (): PadLike[] => [...sources].flatMap((s) => s.pads());
export const extraPadCount = (): number => [...sources].reduce((n, s) => n + s.padCount(), 0);
export function onSourcesChange(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }

/** "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)" -> "xboxwirelesscontroller". */
const nameKey = (id: string): string => id.toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]/g, '');
const vendorProduct = (id: string): string | null => {
  const m = /vendor:\s*([0-9a-f]{4}).*?product:\s*([0-9a-f]{4})/i.exec(id);
  return m ? `${m[1]}:${m[2]}`.toLowerCase() : null;
};

/** Do two Gamepad ids describe the same kind of device? Same vendor+product, or one name containing the other. */
export function sameDevice(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const va = vendorProduct(a); const vb = vendorProduct(b);
  if (va && vb) return va === vb;
  const ka = nameKey(a); const kb = nameKey(b);
  return ka.length >= 4 && kb.length >= 4 && (ka === kb || ka.startsWith(kb) || kb.startsWith(ka));
}

/** Native pads first, then the browser's pads that are not the same device as a native one (matched one to one, so two
 *  identical pads still count as two). A pad seen through both paths is therefore used once. */
export function mergePads(native: readonly PadLike[], web: readonly PadLike[]): PadLike[] {
  const n = native.filter((p): p is NonNullable<PadLike> => !!p);
  const used = new Set<number>();
  const out: PadLike[] = [...n];
  for (const w of web) {
    if (!w) continue;
    const i = n.findIndex((p, k) => !used.has(k) && sameDevice(p.id, w.id));
    if (i >= 0) used.add(i); else out.push(w);
  }
  return out;
}

/** Several pads act as one: a button is down if any pad has it down; each axis takes the largest deflection. */
export function mergeSnapshots(list: readonly PadSnapshot[]): PadSnapshot | null {
  if (list.length === 0) return null;
  if (list.length === 1) return list[0];
  const nb = Math.max(...list.map((s) => s.buttons.length));
  const na = Math.max(...list.map((s) => s.axes.length));
  const buttons = Array.from({ length: nb }, (_, i) => list.some((s) => !!s.buttons[i]));
  const axes = Array.from({ length: na }, (_, i) => list.reduce((best, s) => (Math.abs(s.axes[i] ?? 0) > Math.abs(best) ? (s.axes[i] ?? 0) : best), 0));
  return { buttons, axes };
}
