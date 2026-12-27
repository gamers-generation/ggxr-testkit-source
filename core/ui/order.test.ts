// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { buildGroups, groupOfId, mapToListed, matchesSearch, navOrder, parseIdList, pushRecent, searchResults, splitDescription, stepId, toggleFavourite, type Entry } from './order';

const e = (id: string, category: string, title = id, extra: Partial<Entry> = {}): Entry => ({ manifest: { id, title, category: category as never }, ...extra });
const entries: Entry[] = [
  e('pixels', 'pixel', 'Pixels'),
  e('uniformity-black', 'pixel', 'Uniformity & black level'),
  e('uniformity', 'pixel', 'Uniformity greys', { hidden: true, parentSuite: 'uniformity-black' }),
  e('near-black-white', 'pixel', 'Near-black / white', { hidden: true, parentSuite: 'uniformity-black' }),
  e('hdr-brightness', 'pixel', 'APL windows'),
  e('colour-check', 'color', 'Colour & gamma'),
  e('frame-timing', 'motion', 'Frame timing'),
  e('motion-clarity', 'motion', 'Motion clarity'),
  e('sharpness-text', 'clarity', 'Text clarity'),
  e('field-of-view', 'optics', 'FOV'),
  e('movie-player', 'media', 'Movie player'),
  e('audio-check', 'audio', 'Audio'),
  e('weird', 'zzz', 'Weird'),
];

describe('buildGroups', () => {
  it('is the catalog: five groups in its order, no Recent or Quick check copies, views excluded', () => {
    const g = buildGroups(entries, []);
    expect(g.map((x) => x.title)).toEqual(['Panel & colour', 'Clarity & XR', 'Motion', 'Media', 'Other']);
    expect(g[0].ids).toEqual(['pixels', 'uniformity-black', 'hdr-brightness', 'colour-check']);
    const all = g.flatMap((x) => x.ids);
    expect(new Set(all).size).toBe(all.length);
    expect(all).not.toContain('uniformity'); // hidden
    expect(g.at(-1)?.ids).toEqual(['weird']);
  });
  it('shows Favourites first only when there are any; a favourite appears once more', () => {
    expect(buildGroups(entries, []).some((x) => x.key === 'favourites')).toBe(false);
    expect(buildGroups(entries, ['gone']).some((x) => x.key === 'favourites')).toBe(false);
    const g = buildGroups(entries, ['uniformity', 'uniformity-black', 'gone', 'pixels']);
    expect(g[0]).toMatchObject({ key: 'favourites', ids: ['uniformity-black', 'pixels'] });
    expect(g.flatMap((x) => x.ids).filter((id) => id === 'pixels')).toHaveLength(2);
  });
  it('names the group of an entry', () => {
    expect(groupOfId('pixels').title).toBe('Panel & colour');
    expect(groupOfId('latency-flash').title).toBe('Filming tools');
    expect(groupOfId('weird').title).toBe('Other');
  });
  it('works with no entries', () => { expect(buildGroups([], [])).toEqual([]); });
  it('mapToListed', () => {
    expect(mapToListed(['uniformity', 'near-black-white', 'x', 'hdr-brightness'], entries)).toEqual(['uniformity-black', 'hdr-brightness']);
  });
});

describe('navOrder / stepId', () => {
  it('is the sidebar order, each listed test once', () => {
    const o = navOrder(entries);
    expect(new Set(o).size).toBe(o.length);
    expect(o.length).toBe(entries.filter((x) => !x.hidden).length);
    expect(o[0]).toBe('pixels');
  });
  it('wraps and handles unknown current', () => {
    expect(stepId(['a', 'b', 'c'], 'c', 1)).toBe('a');
    expect(stepId(['a', 'b', 'c'], 'a', -1)).toBe('c');
    expect(stepId(['a', 'b'], 'zzz', 1)).toBe('a');
    expect(stepId(['a', 'b'], null, -1)).toBe('b');
    expect(stepId([], 'a', 1)).toBeNull();
  });
});

describe('favourites / recent', () => {
  it('toggles', () => {
    expect(toggleFavourite(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleFavourite(['a', 'b'], 'a')).toEqual(['b']);
  });
  it('keeps the last 5, newest first, no duplicates', () => {
    let r: string[] = [];
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'c']) r = pushRecent(r, id);
    expect(r).toEqual(['c', 'f', 'e', 'd', 'b']);
  });
  it('parses stored lists defensively', () => {
    expect(parseIdList('["a",1,"b"]')).toEqual(['a', 'b']);
    expect(parseIdList('{bad')).toEqual([]);
    expect(parseIdList(null)).toEqual([]);
    expect(parseIdList('{"a":1}')).toEqual([]);
  });
});

describe('search', () => {
  it('matches title, id, category and group', () => {
    const solid = entries[0];
    expect(matchesSearch(solid, 'pixels')).toBe(true);
    expect(matchesSearch(solid, 'PIXELS')).toBe(true);
    expect(matchesSearch(solid, 'pixel')).toBe(true);
    expect(matchesSearch(solid, 'panel')).toBe(true);
    expect(matchesSearch(entries[2], 'colour')).toBe(true); // a view is found by its suite's group
    expect(matchesSearch(solid, 'motion')).toBe(false);
    expect(matchesSearch(solid, '')).toBe(true);
  });
  it('finds hidden view tests and resolves them to their suite with that view active', () => {
    const r = searchResults(entries, 'near-black');
    expect(r).toEqual([{ id: 'uniformity-black', title: 'Uniformity & black level', view: 'near-black-white', viewTitle: 'Near-black / white' }]);
  });
  it('lists a suite once (no view) when the suite itself matches, even if its views match too', () => {
    const r = searchResults(entries, 'uniformity');
    expect(r).toEqual([{ id: 'uniformity-black', title: 'Uniformity & black level' }]);
  });
  it('finds ordinary tests and nothing for a miss', () => {
    expect(searchResults(entries, 'frame').map((x) => x.id)).toEqual(['frame-timing']);
    expect(searchResults(entries, 'nothing-like-this')).toEqual([]);
  });
});

describe('splitDescription', () => {
  it('uses the first sentence', () => {
    expect(splitDescription('Fills the screen. More detail follows here.')).toEqual({ short: 'Fills the screen.', rest: 'More detail follows here.' });
  });
  it('truncates a long first sentence at a word with the full text as rest', () => {
    const long = 'word '.repeat(60).trim() + '.';
    const r = splitDescription(long);
    expect(r.short.length).toBeLessThanOrEqual(165);
    expect(r.short.endsWith('…')).toBe(true);
    expect(r.rest).toBe(long);
  });
  it('handles empty and single short text', () => {
    expect(splitDescription('')).toEqual({ short: '', rest: '' });
    expect(splitDescription('Just this')).toEqual({ short: 'Just this', rest: '' });
  });
});
