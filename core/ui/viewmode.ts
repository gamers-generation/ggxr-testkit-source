// SPDX-License-Identifier: GPL-3.0-only
// View: Simple | Advanced. ADVANCED is the one table of what Simple hides, used by the Windows panel and the Android
// launcher; a new feature that belongs to Advanced gets a row here. Simple only hides: nothing is deleted or reset.
// Pure apart from the key / value store passed in.
import { CATALOG } from '../tests/catalog';

export type ViewMode = 'simple' | 'advanced';

/** `catalogGroups`: test list groups (core/tests/catalog.ts) that belong to the feature. Markup that belongs to a feature
 *  carries data-adv="<feature>". */
export const ADVANCED = {
  'favourites': {},              // sidebar group, stars, Home tile, the X action and its hint
  'filming-tools': { catalogGroups: ['filming'] },
  'more-options': {},            // the closed row under a test's settings (a changed value keeps it)
  'shootout': {},                // Menu (stays while a playlist runs)
  'lan-sync': {},                // Menu (stays while LAN is on)
  'measure': {},                 // Android: Results > Measure
  'connect-pc': {},              // Android: More > Connect to PC
} as const satisfies Record<string, { catalogGroups?: readonly string[] }>;

export type Feature = keyof typeof ADVANCED;

/** Whether a feature is on screen. `active` is what is running or set right now, which is never hidden. */
export function shows(mode: ViewMode, feature: Feature, active = false): boolean {
  return mode === 'advanced' || active || !Object.prototype.hasOwnProperty.call(ADVANCED, feature);
}

const hiddenGroups = (mode: ViewMode): string[] =>
  Object.entries(ADVANCED).flatMap(([f, row]) => ('catalogGroups' in row && !shows(mode, f as Feature) ? [...row.catalogGroups] : []));

/** A test that Simple leaves out of the lists. Search still finds it, and links, playlists and the remote open it. */
export function isAdvancedTest(id: string): boolean {
  const hidden = hiddenGroups('simple');
  return CATALOG.some((g) => hidden.includes(g.key) && g.ids.includes(id));
}

/** The groups a test list draws. */
export function visibleGroups<T extends { key: string }>(groups: readonly T[], mode: ViewMode): T[] {
  const hidden = hiddenGroups(mode);
  return groups.filter((g) => !hidden.includes(g.key) && (g.key !== 'favourites' || shows(mode, 'favourites')));
}

/** The tests previous / next step through. The current one stays in, so stepping from a hidden tool goes to its neighbour. */
export function stepOrder(ids: readonly string[], mode: ViewMode, current?: string | null): string[] {
  return ids.filter((id) => mode === 'advanced' || id === current || !isAdvancedTest(id));
}

/** The "More options" row: in Simple only a changed value keeps it on the page. */
export function moreRowShown(mode: ViewMode, m: { count: number; changed: boolean }): boolean {
  return m.count > 0 && shows(mode, 'more-options', m.changed);
}

export interface PageState {
  screen: 'start' | 'test' | 'shootout' | 'scorecard' | 'quick';
  testId?: string | null;
  playlistRunning: boolean;
}

/** The open page is one the view hides: go Home. A running test is not touched. */
export function pageHidden(mode: ViewMode, s: PageState): boolean {
  if (s.screen === 'test') return !!s.testId && isAdvancedTest(s.testId) && !shows(mode, 'filming-tools');
  return s.screen === 'shootout' && !shows(mode, 'shootout', s.playlistRunning);
}

// --- saved per device ------------------------------------------------------------------------------------------------
export const VIEW_KEY = 'ggxr.view';
export interface ViewStore { getItem(k: string): string | null; setItem(k: string, v: string): void }

/** The saved view; null before the first run of 0.2.0 has decided (or the storage cannot be read). */
export function readView(kv: ViewStore): ViewMode | null {
  try {
    const v = kv.getItem(VIEW_KEY);
    return v === 'simple' || v === 'advanced' ? v : null;
  } catch { return null; }
}

export function saveView(kv: ViewStore, mode: ViewMode): void {
  try { kv.setItem(VIEW_KEY, mode); } catch { /* storage unavailable: the view holds for this run */ }
}

/** First run: an install that already has favourites, saved playlists or saved scorecards starts in Advanced. */
export function firstView(saved: { favourites?: number; playlists?: number; scorecards?: number }): ViewMode {
  return (saved.favourites ?? 0) + (saved.playlists ?? 0) + (saved.scorecards ?? 0) > 0 ? 'advanced' : 'simple';
}

// --- the switch and the marked-up parts (DOM) ------------------------------------------------------------------------
/** Show or hide every [data-adv] element, and mark the switch's current side (the controller's default in its layer). */
export function applyView(root: ParentNode, mode: ViewMode, active: Partial<Record<Feature, boolean>> = {}): void {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-adv]'))) {
    const f = el.dataset.adv as Feature;
    el.hidden = !shows(mode, f, active[f]);
  }
  for (const b of Array.from(root.querySelectorAll<HTMLElement>('[data-view]'))) {
    const on = b.dataset.view === mode;
    b.setAttribute('aria-pressed', String(on));
    b.toggleAttribute('data-pad-default', on);
  }
}
