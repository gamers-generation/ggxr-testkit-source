// SPDX-License-Identifier: GPL-3.0-only
// Panel window state: pure helpers (no electron import) for second-instance recovery and restoring saved bounds.
export interface Rect { x: number; y: number; width: number; height: number }

export interface SavedWindowState { bounds?: Rect; maximized?: boolean }

/** Overlap area of two rectangles (0 when they do not intersect). */
export function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * True when the window is reachable: at least `minVisible` x `minVisible` px of it lies on some display's area
 * (so a title bar can be grabbed). Used to decide whether a window has been stranded off-screen.
 */
export function boundsVisible(bounds: Rect, displays: readonly Rect[], minVisible = 100): boolean {
  return displays.some((d) => {
    const w = Math.min(bounds.x + bounds.width, d.x + d.width) - Math.max(bounds.x, d.x);
    const h = Math.min(bounds.y + bounds.height, d.y + d.height) - Math.max(bounds.y, d.y);
    return w >= Math.min(minVisible, bounds.width) && h >= Math.min(minVisible, bounds.height);
  });
}

/** Bounds of a window of the given size centred on an area. */
export function centreOn(area: Rect, width: number, height: number): Rect {
  const w = Math.min(width, area.width);
  const h = Math.min(height, area.height);
  return { x: Math.round(area.x + (area.width - w) / 2), y: Math.round(area.y + (area.height - h) / 2), width: w, height: h };
}

export function parseWindowState(raw: string | null | undefined): SavedWindowState {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as { bounds?: Partial<Rect>; maximized?: unknown };
    const b = v?.bounds;
    const ok = b && [b.x, b.y, b.width, b.height].every((n) => typeof n === 'number' && Number.isFinite(n)) && (b.width as number) > 0 && (b.height as number) > 0;
    return { ...(ok ? { bounds: b as Rect } : {}), ...(v?.maximized === true ? { maximized: true } : {}) };
  } catch { return {}; }
}

/** Saved bounds if they are still on a connected display, else null (use the default centred placement). */
export function restorableBounds(saved: SavedWindowState, displays: readonly Rect[]): Rect | null {
  return saved.bounds && boundsVisible(saved.bounds, displays) ? saved.bounds : null;
}
