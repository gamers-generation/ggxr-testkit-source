// SPDX-License-Identifier: GPL-3.0-only
// Which control of the panel gets the focus when a controller has none (PadNav's page layer).
import { focusables, type PageFocus } from './padfocus';

export interface PanelState {
  screen: 'start' | 'test' | 'shootout' | 'scorecard' | 'quick';
  quickRunning: boolean;
}

/** Home: Quick check. A test page: Open / Close test. Other screens: their first control. A running Quick check: none, so
 *  that A keeps meaning Yes. */
export function panelPage(s: PanelState, get: (id: string) => HTMLElement): PageFocus {
  if (s.screen === 'quick' && s.quickRunning) return { screen: 'quick-run', main: null };
  const first = (id: string, wanted?: string): HTMLElement | null => {
    const els = focusables(get(id));
    return els.find((e) => e === (wanted ? get(wanted) : null)) ?? els[0] ?? null;
  };
  return {
    screen: s.screen,
    main: s.screen === 'start' ? () => first('start', 'start-quick') : s.screen === 'test' ? () => get('btn-open') : () => first(`screen-${s.screen}`),
  };
}
