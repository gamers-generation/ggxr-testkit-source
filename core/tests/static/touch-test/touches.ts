// SPDX-License-Identifier: GPL-3.0-only
// Which fingers are down, and the feed of pointer readings from a surface. A finger that is cancelled, loses capture or
// is otherwise lost is dropped, so no marker outlives its finger.

export interface Finger { n: number; x: number; y: number }

export class Touches {
  private readonly map = new Map<number, Finger>();
  max = 0;
  /** Returns the finger's number: the lowest one not in use. */
  down(id: number, x: number, y: number): number {
    this.map.delete(id);
    const used = new Set([...this.map.values()].map((f) => f.n));
    let n = 1;
    while (used.has(n)) n++;
    this.map.set(id, { n, x, y });
    this.max = Math.max(this.max, this.map.size);
    return n;
  }
  get(id: number): Finger | undefined { return this.map.get(id); }
  move(id: number, x: number, y: number): void { const f = this.map.get(id); if (f) { f.x = x; f.y = y; } }
  up(id: number): boolean { return this.map.delete(id); }
  clear(): void { this.map.clear(); }
  get count(): number { return this.map.size; }
  list(): Finger[] { return [...this.map.values()].sort((a, b) => a.n - b.n); }
}

export interface FeedHandlers {
  /** A reading of one finger: the straight stretch from its previous reading (the same point when it just landed). */
  stroke?(x0: number, y0: number, x1: number, y1: number): void;
  /** The set of fingers or their places changed. */
  change(): void;
}

interface Pt {
  pointerId: number; pointerType: string; clientX: number; clientY: number; buttons?: number;
  preventDefault?(): void; getCoalescedEvents?(): Pt[];
}

type Target = { addEventListener(t: string, f: (e: any) => void): void; removeEventListener(t: string, f: (e: any) => void): void };

/** Attach to the surface (and window, for focus loss). Returns the detach function. The mouse is not a finger. */
export function feedTouches(surface: Target & { setPointerCapture?(id: number): void }, win: Target, t: Touches, h: FeedHandlers): () => void {
  const added: [Target, string, (e: any) => void][] = [];
  const on = (el: Target, type: string, f: (e: any) => void): void => { el.addEventListener(type, f); added.push([el, type, f]); };
  const readings = (e: Pt): Pt[] => {
    const c = e.getCoalescedEvents?.() ?? [];
    return c.length ? c : [e];
  };
  const track = (e: Pt): void => {
    for (const p of readings(e)) {
      const f = t.get(e.pointerId);
      if (!f) return;
      h.stroke?.(f.x, f.y, p.clientX, p.clientY);
      t.move(e.pointerId, p.clientX, p.clientY);
    }
  };
  const drop = (id: number): void => { if (t.up(id)) h.change(); };
  const dropAll = (): void => { if (t.count) { t.clear(); h.change(); } };

  on(surface, 'pointerdown', (e: Pt) => {
    if (e.pointerType === 'mouse') return;
    e.preventDefault?.();
    try { surface.setPointerCapture?.(e.pointerId); } catch { /* already gone */ }
    t.down(e.pointerId, e.clientX, e.clientY);
    h.stroke?.(e.clientX, e.clientY, e.clientX, e.clientY);
    h.change();
  });
  on(surface, 'pointermove', (e: Pt) => {
    if (!t.get(e.pointerId)) return;
    if (e.buttons === 0) { drop(e.pointerId); return; } // the lift never arrived
    track(e);
    h.change();
  });
  on(surface, 'pointerup', (e: Pt) => { track(e); drop(e.pointerId); });
  on(surface, 'pointercancel', (e: Pt) => drop(e.pointerId));
  on(surface, 'lostpointercapture', (e: Pt) => drop(e.pointerId));
  // Backstops: the system says no finger is left, or the window lost the screen.
  for (const type of ['touchend', 'touchcancel']) on(surface, type, (e: { touches?: { length: number } }) => { if (e.touches?.length === 0) dropAll(); });
  on(win, 'blur', dropAll);

  return () => { for (const [el, type, f] of added) el.removeEventListener(type, f); added.length = 0; };
}
