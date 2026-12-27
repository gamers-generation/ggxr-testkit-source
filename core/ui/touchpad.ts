// SPDX-License-Identifier: GPL-3.0-only
// The panel's touch pad shows by itself while a test is open on a screen other than the one the panel is on.
export interface ScreenBounds { id: number; bounds: { x: number; y: number; width: number; height: number } }

/** The display a window centred at (x, y) is on, or null when none holds it. */
export function displayAt(displays: readonly ScreenBounds[], x: number, y: number): number | null {
  return displays.find((d) => x >= d.bounds.x && x < d.bounds.x + d.bounds.width && y >= d.bounds.y && y < d.bounds.y + d.bounds.height)?.id ?? null;
}

/** testDisplay: where the test window was opened (null = none). panelDisplay: where this window is. */
export function showTouchpad(testDisplay: number | null, panelDisplay: number | null): boolean {
  return testDisplay !== null && panelDisplay !== null && testDisplay !== panelDisplay;
}
