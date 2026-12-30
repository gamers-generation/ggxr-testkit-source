// SPDX-License-Identifier: GPL-3.0-only
// Who can run the Touchscreen test. Pure: the panel, the launcher, the test window and the main process all ask here.

/** What is known about the display that would show the test. */
export interface TouchEnv {
  /** navigator.maxTouchPoints of the page (a property of the machine, not of one display). */
  maxTouchPoints?: number;
  /** What the shell knows about this one display (DisplayDescriptor.touch); undefined = unknown. */
  displayTouch?: boolean;
  /** Known XR glasses never have a touchscreen. */
  glasses?: boolean;
}

export const TOUCH_TEST_ID = 'touch-test';
export const TOUCH_IDS: readonly string[] = [TOUCH_TEST_ID, 'touch-dead-spots', 'touch-multi'];

export function hasTouch(env: TouchEnv): boolean {
  if (env.glasses || env.displayTouch === false) return false;
  return env.displayTouch === true || (env.maxTouchPoints ?? 0) > 0;
}

/** This page's own machine (no display chosen). */
export const ambientTouchEnv = (): TouchEnv =>
  ({ maxTouchPoints: typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints ?? 0 });

/** Android: the test starts on the handheld's own screen even when the other tests go to an external display. Swap displays
 *  moves it, for handhelds with two touchscreens. */
export const runsOnHandheld = (id: string): boolean => TOUCH_IDS.includes(id);
/** One line for the test page and the launcher. */
export const ANDROID_TOUCH_NOTE = 'Starts on this screen. Swap displays moves it to a second touchscreen.';
export const NO_TOUCH_MESSAGE = 'This display has no touchscreen, so the Touchscreen test cannot run on it.';

/**
 * Fill DisplayDescriptor.touch from the OS's per-display answer (Electron Display.touchSupport). When the machine has a
 * built-in panel, an external display that does not report touch is taken to have none (glasses, monitors).
 */
export function markTouch<T extends { internal: boolean; touch?: boolean }>(list: readonly T[]): T[] {
  const hasInternal = list.some((d) => d.internal);
  return list.map((d) => (d.touch === undefined && hasInternal && !d.internal ? { ...d, touch: false } : d));
}
