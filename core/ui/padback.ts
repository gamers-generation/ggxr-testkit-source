// SPDX-License-Identifier: GPL-3.0-only
// What Back (Y or B; Android's system Back) does in the panel and the launcher. One step per press, in this order: leave
// an engaged control, close the dialog, close the menu, a test page to the list, a screen to Home. On Home: nothing.
// It never quits.

export interface BackState {
  /** A power measurement covers the screens: Back stops it. */
  powerRunning?: boolean;
  /** A slider or select is being changed. */
  engaged: boolean;
  dialog: boolean;
  menu: boolean;
  screen: 'start' | 'test' | 'shootout' | 'scorecard' | 'quick';
  /** The focus is in the test list. */
  focusInList: boolean;
  /** The list shows search results. */
  search: boolean;
}

export type BackStep = 'stop-power' | 'leave-control' | 'close-dialog' | 'close-menu' | 'focus-list' | 'clear-search' | 'home' | 'none';

export function backStep(s: BackState): BackStep {
  if (s.powerRunning) return 'stop-power';
  if (s.engaged) return 'leave-control';
  if (s.dialog) return 'close-dialog';
  if (s.menu) return 'close-menu';
  if (s.screen === 'test') return s.focusInList ? 'home' : 'focus-list';
  if (s.screen !== 'start') return 'home';
  return s.search ? 'clear-search' : 'none';
}
