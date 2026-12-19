// SPDX-License-Identifier: GPL-3.0-only
// Pure helpers for the panel test list: Quick check order, categories, favourites, recent, search, description split.
import type { TestEntry } from '../types';

export const QUICK_CHECK: readonly string[] = [
  'solid-color', 'uniformity-black', 'frame-timing', 'motion-clarity', 'edge-sharpness', 'text-clarity',
  'chart-native', 'gradients-gamma', 'glare-reflections', 'fov-overlay', 'apl-windows', 'patch-sequencer',
];

/** The four panel groups, mapped from test category. */
export const GROUPS: readonly { key: string; title: string; categories: readonly string[] }[] = [
  { key: 'panel-colour', title: 'Panel & colour', categories: ['pixel', 'color', 'hdr'] },
  { key: 'clarity-optics', title: 'Clarity & optics', categories: ['clarity', 'optics'] },
  { key: 'motion', title: 'Motion', categories: ['motion'] },
  { key: 'media-audio', title: 'Media & audio', categories: ['media', 'audio'] },
];

export const RECENT_MAX = 5;

export function groupOfCategory(cat: string): { key: string; title: string } {
  return GROUPS.find((g) => g.categories.includes(cat)) ?? { key: 'other', title: 'Other' };
}

export interface OrderGroup { key: string; title: string; ids: string[]; collapsible: boolean }
/** An entry as the panel sees it. `hidden` tests are views of a suite (`parentSuite`) and are never listed. */
export type Entry = Pick<TestEntry, 'manifest'> & { hidden?: boolean; parentSuite?: string };

/** Map ids to listed ids: a hidden test maps to its suite, unknown ids are dropped silently, duplicates removed. */
export function mapToListed(ids: readonly string[], entries: readonly Entry[]): string[] {
  const byId = new Map(entries.map((e) => [e.manifest.id, e]));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    let e = byId.get(raw);
    if (e?.hidden && e.parentSuite) e = byId.get(e.parentSuite);
    if (!e || e.hidden || seen.has(e.manifest.id)) continue;
    seen.add(e.manifest.id);
    out.push(e.manifest.id);
  }
  return out;
}

/**
 * Groups in panel order: Favourites, Recent (both only when non-empty), Quick check, then the four groups with the
 * remaining tests sorted by title. Each listed test appears once in Quick check / the groups; hidden tests (suite views)
 * are excluded. Favourites and Recent are shortcuts and map hidden ids to their suite.
 */
export function buildGroups(entries: readonly Entry[], favourites: readonly string[], recent: readonly string[]): OrderGroup[] {
  const listed = entries.filter((e) => !e.hidden);
  const known = new Set(listed.map((e) => e.manifest.id));
  const groups: OrderGroup[] = [];
  const favs = mapToListed(favourites, entries);
  if (favs.length) groups.push({ key: 'favourites', title: 'Favourites', ids: favs, collapsible: false });
  const rec = mapToListed(recent, entries).slice(0, RECENT_MAX);
  if (rec.length) groups.push({ key: 'recent', title: 'Recent', ids: rec, collapsible: false });
  const quick = QUICK_CHECK.filter((id) => known.has(id));
  if (quick.length) groups.push({ key: 'quick', title: 'Quick check', ids: quick, collapsible: false });
  const inQuick = new Set(quick);

  const rest = listed.filter((e) => !inQuick.has(e.manifest.id));
  const extraKeys: string[] = [];
  for (const g of [...GROUPS, { key: 'other', title: 'Other', categories: [] as string[] }]) {
    const list = rest
      .filter((e) => (g.key === 'other' ? groupOfCategory(e.manifest.category).key === 'other' : g.categories.includes(e.manifest.category)))
      .sort((a, b) => a.manifest.title.localeCompare(b.manifest.title));
    if (list.length === 0) continue;
    extraKeys.push(g.key);
    groups.push({ key: `cat:${g.key}`, title: g.title, ids: list.map((e) => e.manifest.id), collapsible: true });
  }
  return groups;
}

/** Flat order of listed tests: Quick check first, then the groups; each id once. */
export function navOrder(entries: readonly Entry[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const g of buildGroups(entries, [], [])) {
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

const groupTitleOf = (cat: string): string => groupOfCategory(cat).title;

/** Search by title, id, category or group, case-insensitive; every word must match. */
export function matchesSearch(e: Entry, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = `${e.manifest.title} ${e.manifest.id} ${e.manifest.category} ${groupTitleOf(e.manifest.category)}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

export interface SearchResult { id: string; title: string; /** Suite view to open (set when only a hidden view matched). */ view?: string; viewTitle?: string }

/** Search results as listed rows. Hidden view tests are found too: they resolve to their suite with that view active. */
export function searchResults(entries: readonly Entry[], query: string): SearchResult[] {
  const byId = new Map(entries.map((e) => [e.manifest.id, e]));
  const out: SearchResult[] = [];
  const index = new Map<string, number>();
  const add = (r: SearchResult, replace = false) => {
    const i = index.get(r.id);
    if (i === undefined) { index.set(r.id, out.length); out.push(r); } else if (replace) out[i] = r;
  };
  for (const g of buildGroups(entries, [], [])) {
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
