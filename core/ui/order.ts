// SPDX-License-Identifier: GPL-3.0-only
// Pure helpers for the panel test list: catalog groups, Quick check order, favourites, recent, search, description split.
import type { TestEntry } from '../types';
import { CATALOG, CATALOG_IDS } from '../tests/catalog';
import { ambientTouchEnv, hasTouch, type TouchEnv } from '../tests/touch';
import { SUITE_ALIASES, TEST_ALIASES, entryIdOf, resolveRef } from '../tests/aliases';

export const QUICK_CHECK: readonly string[] = [
  'pixels', 'uniformity-black', 'frame-timing', 'motion-clarity', 'sharpness-text',
  'colour-check', 'geometry-reflections', 'field-of-view', 'hdr-brightness', 'patch-sequencer',
];

export const RECENT_MAX = 5;

/** The catalog group an entry belongs to (a suite view: its suite's). Entries the catalog does not name are 'Other'. */
export function groupOfId(id: string): { key: string; title: string } {
  return CATALOG.find((g) => g.ids.includes(id)) ?? { key: 'other', title: 'Other' };
}

export interface OrderGroup { key: string; title: string; ids: string[] }
/** An entry as the panel sees it. `hidden` tests are views of a suite (`parentSuite`) and are never listed. */
export type Entry = Pick<TestEntry, 'manifest'> & { hidden?: boolean; parentSuite?: string };

/** The entries this display can run: tests that need a touchscreen are left out without one. */
export function availableEntries(entries: readonly Entry[], touch: TouchEnv = ambientTouchEnv()): readonly Entry[] {
  return hasTouch(touch) ? entries : entries.filter((e) => !e.manifest.needs?.includes('touch'));
}

/** Map ids to listed ids: a hidden test maps to its suite, unknown ids are dropped silently, duplicates removed. */
export function mapToListed(ids: readonly string[], all: readonly Entry[], touch?: TouchEnv): string[] {
  const entries = availableEntries(all, touch);
  const byId = new Map(entries.map((e) => [e.manifest.id, e]));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    let e = byId.get(entryIdOf(raw)) ?? byId.get(raw);
    if (e?.hidden && e.parentSuite) e = byId.get(e.parentSuite);
    if (!e || e.hidden || seen.has(e.manifest.id)) continue;
    seen.add(e.manifest.id);
    out.push(e.manifest.id);
  }
  return out;
}

/**
 * The sidebar: Favourites (only when there are any), then the catalog's five groups in its order. Each listed test
 * appears once, plus once in Favourites; hidden tests (suite views) are excluded.
 */
export function buildGroups(all: readonly Entry[], favourites: readonly string[], touch?: TouchEnv): OrderGroup[] {
  const entries = availableEntries(all, touch);
  const listed = entries.filter((e) => !e.hidden);
  const known = new Set(listed.map((e) => e.manifest.id));
  const groups: OrderGroup[] = [];
  const favs = mapToListed(favourites, entries, touch);
  if (favs.length) groups.push({ key: 'favourites', title: 'Favourites', ids: favs });
  for (const g of CATALOG) {
    const ids = g.ids.filter((id) => known.has(id));
    if (ids.length) groups.push({ key: g.key, title: g.title, ids });
  }
  const other = listed.map((e) => e.manifest.id).filter((id) => !CATALOG_IDS.includes(id));
  if (other.length) groups.push({ key: 'other', title: 'Other', ids: other });
  return groups;
}

/** Flat order of listed tests, as in the sidebar without Favourites. */
export function navOrder(entries: readonly Entry[], touch?: TouchEnv): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const g of buildGroups(entries, [], touch)) {
    for (const id of g.ids) if (!seen.has(id)) { seen.add(id); out.push(id); }
  }
  return out;
}

/** Next/previous id in `order` (wraps). Unknown/absent current starts from the first (next) or last (previous). */
export function stepId(order: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (order.length === 0) return null;
  const i = current === null ? -1 : order.indexOf(current);
  if (i < 0) return delta === 1 ? order[0] : order[order.length - 1];
  return order[(i + delta + order.length) % order.length];
}

export function toggleFavourite(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

/** Most recent first, no duplicates, capped at RECENT_MAX. */
export function pushRecent(list: readonly string[], id: string, max = RECENT_MAX): string[] {
  return [id, ...list.filter((x) => x !== id)].slice(0, max);
}

/** Parse a stored JSON string list defensively. */
export function parseIdList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

/** Search by title, id, category or group, case-insensitive; every word must match. */
export function matchesSearch(e: Entry, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = `${e.manifest.title} ${e.manifest.id} ${e.manifest.category} ${groupOfId(e.parentSuite ?? e.manifest.id).title}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}
export interface SearchResult {
  id: string; title: string;
  /** Suite view to open (set when only a hidden view matched). */
  view?: string; viewTitle?: string;
  /** Settings that make the view show what an old name meant (a merged test). */
  params?: Record<string, unknown>;
}

/** Old names that no longer appear anywhere else, so a search for them still lands on the right view. */
function oldNameResults(byId: ReadonlyMap<string, Entry>, words: readonly string[]): SearchResult[] {
  const out: SearchResult[] = [];
  const olds: [string, string][] = [...Object.entries(TEST_ALIASES), ...Object.entries(SUITE_ALIASES)].map(([id, a]) => [id, a.was]);
  for (const [id, was] of olds) {
    const hay = `${was} ${id}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    const r = resolveRef({ testId: id });
    const entry = byId.get(r.testId);
    const view = r.view ? byId.get(r.view) : undefined;
    if (entry && view) out.push({ id: r.testId, title: entry.manifest.title, view: view.manifest.id, viewTitle: view.manifest.title, ...(r.from && r.params ? { params: r.params } : {}) });
  }
  return out;
}

/** Search results as listed rows. Hidden view tests are found too: they resolve to their suite with that view active. */
export function searchResults(all: readonly Entry[], query: string, touch?: TouchEnv): SearchResult[] {
  const entries = availableEntries(all, touch);
  const byId = new Map(entries.map((e) => [e.manifest.id, e]));
  const out: SearchResult[] = [];
  const index = new Map<string, number>();
  const add = (r: SearchResult, replace = false) => {
    const i = index.get(r.id);
    if (i === undefined) { index.set(r.id, out.length); out.push(r); } else if (replace) out[i] = r;
  };
  for (const g of buildGroups(entries, [], touch)) {
    for (const id of g.ids) {
      const e = byId.get(id);
      if (e && matchesSearch(e, query)) add({ id, title: e.manifest.title }, !!index.get(id));
    }
  }
  for (const e of entries) {
    if (!e.hidden || !e.parentSuite || !matchesSearch(e, query)) continue;
    const suite = byId.get(e.parentSuite);
    if (!suite) continue;
    // If the suite itself matched it is already listed without a view; otherwise open it on the matching view.
    if (!index.has(suite.manifest.id)) add({ id: suite.manifest.id, title: suite.manifest.title, view: e.manifest.id, viewTitle: e.manifest.title });
  }
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) for (const r of oldNameResults(byId, words)) if (!index.has(r.id)) add(r);
  return out;
}

/** Short description: the first sentence if short enough, else up to ~max chars cut at a word. `rest` is what "More" reveals. */
export function splitDescription(text: string, max = 160): { short: string; rest: string } {
  const t = (text ?? '').trim();
  if (!t) return { short: '', rest: '' };
  const m = /^(.+?[.!?])(\s|$)/s.exec(t);
  const first = m ? m[1] : t;
  if (first.length > max) {
    const cut = first.lastIndexOf(' ', max);
    return { short: first.slice(0, cut > max * 0.5 ? cut : max).trimEnd() + '…', rest: t };
  }
  return { short: first, rest: t.slice(m ? m[0].length : first.length).trim() };
}
