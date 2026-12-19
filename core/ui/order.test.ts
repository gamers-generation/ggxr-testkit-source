// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { buildGroups, groupOfCategory, mapToListed, matchesSearch, navOrder, parseIdList, pushRecent, QUICK_CHECK, searchResults, splitDescription, stepId, toggleFavourite, type Entry } from './order';

const e = (id: string, category: string, title = id, extra: Partial<Entry> = {}): Entry => ({ manifest: { id, title, category: category as never }, ...extra });
const entries: Entry[] = [
  e('solid-color', 'pixel', 'Solid colour'),
  e('uniformity-black', 'pixel', 'Uniformity & black level', { }),
  e('uniformity', 'pixel', 'Uniformity greys', { hidden: true, parentSuite: 'uniformity-black' }),
  e('near-black-white', 'pixel', 'Near-black / white', { hidden: true, parentSuite: 'uniformity-black' }),
  e('apl-windows', 'pixel', 'APL windows'),
  e('dead-pixel-hunt', 'pixel', 'Dead-pixel hunt'),
  e('color-bars', 'color', 'Colour bars'),
  e('gamut-hdr-info', 'hdr', 'Gamut / HDR info'),
  e('frame-timing', 'motion', 'Frame timing'),
  e('cadence-24p', 'motion', 'Cadence'),
  e('text-clarity', 'clarity', 'Text clarity'),
  e('fov-overlay', 'optics', 'FOV'),
  e('movie-player', 'media', 'Movie player'),
  e('audio-check', 'audio', 'Audio'),
  e('weird', 'zzz', 'Weird'),
];

describe('buildGroups', () => {
  it('puts Quick check first in the fixed order, skipping missing and hidden ids silently', () => {
    const g = buildGroups(entries, [], []);
    expect(g[0].key).toBe('quick');
    expect(g[0].ids).toEqual(['solid-color', 'uniformity-black', 'frame-timing', 'text-clarity', 'fov-overlay', 'apl-windows']);
    expect(QUICK_CHECK[1]).toBe('uniformity-black');
    expect(g[0].ids).not.toContain('uniformity'); // hidden
  });
  it('lists each test once: the four groups hold only the rest, sorted by title, hidden tests excluded', () => {
    const g = buildGroups(entries, [], []);
    expect(g.filter((x) => x.key.startsWith('cat:')).map((x) => x.title)).toEqual(['Panel & colour', 'Motion', 'Media & audio', 'Other']);
    const all = g.flatMap((x) => x.ids);
    expect(new Set(all).size).toBe(all.length);
    expect(all).not.toContain('uniformity');
    expect(all).not.toContain('near-black-white');
    expect(g.find((x) => x.key === 'cat:panel-colour')?.ids).toEqual(['color-bars', 'dead-pixel-hunt', 'gamut-hdr-info']);
    expect(g.find((x) => x.key === 'cat:media-audio')?.ids).toEqual(['audio-check', 'movie-player']);
    expect(g.find((x) => x.key === 'cat:other')?.ids).toEqual(['weird']);
  });
  it('maps categories to the four groups', () => {
    expect(groupOfCategory('pixel').title).toBe('Panel & colour');
    expect(groupOfCategory('color').title).toBe('Panel & colour');
    expect(groupOfCategory('hdr').title).toBe('Panel & colour');
    expect(groupOfCategory('clarity').title).toBe('Clarity & optics');
    expect(groupOfCategory('optics').title).toBe('Clarity & optics');
    expect(groupOfCategory('motion').title).toBe('Motion');
    expect(groupOfCategory('audio').title).toBe('Media & audio');
    expect(groupOfCategory('media').title).toBe('Media & audio');
  });
  it('Favourites/Recent map hidden tests to their suite, dedupe and drop unknown ids', () => {
    const g = buildGroups(entries, ['uniformity', 'uniformity-black', 'gone', 'solid-color'], ['near-black-white', 'gone', 'solid-color']);
    expect(g.map((x) => x.key).slice(0, 3)).toEqual(['favourites', 'recent', 'quick']);
    expect(g[0].ids).toEqual(['uniformity-black', 'solid-color']);
    expect(g[1].ids).toEqual(['uniformity-black', 'solid-color']);
    expect(buildGroups(entries, ['gone'], []).some((x) => x.key === 'favourites')).toBe(false);
  });
  it('works with no entries', () => { expect(buildGroups([], [], [])).toEqual([]); });
  it('mapToListed', () => {
    expect(mapToListed(['uniformity', 'near-black-white', 'x', 'apl-windows'], entries)).toEqual(['uniformity-black', 'apl-windows']);
  });
});

describe('navOrder / stepId', () => {
  it('is quick check then the rest, each listed test once', () => {
    const o = navOrder(entries);
    expect(new Set(o).size).toBe(o.length);
    expect(o.length).toBe(entries.filter((x) => !x.hidden).length);
    expect(o[0]).toBe('solid-color');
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
    expect(matchesSearch(solid, 'solid')).toBe(true);
    expect(matchesSearch(solid, 'SOLID-COLOR')).toBe(true);
    expect(matchesSearch(solid, 'pixel')).toBe(true);
    expect(matchesSearch(solid, 'panel')).toBe(true);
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
