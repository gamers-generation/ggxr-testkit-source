// SPDX-License-Identifier: GPL-3.0-only
// Every id of 0.1.4: what it resolves to (id, view, params), that resolving again changes nothing, and that it loads.
import { describe, expect, it, vi } from 'vitest';
import { discoverTests, isSuite } from '../runner/loader';
import { defaultParams } from '../runner/params';
import { mapToListed, searchResults } from '../ui/order';
import { sanitizeStep } from '../ui/playlist';
import { parseCards } from '../ui/scorecard';
import { aliasParams, oldRef, entryIdOf, migrateIds, resolveRef, testIdOf, viewRequest, SUITE_ALIASES, TEST_ALIASES, type Ref } from './aliases';
import { CATALOG, CATALOG_IDS } from './catalog';

const registry = discoverTests('local');
const byId = new Map(registry.map((e) => [e.manifest.id, e]));

/** Old test id, params it might have been saved with, and exactly what that means now. */
const TESTS: [string, Record<string, unknown> | undefined, string, string, Record<string, unknown> | undefined][] = [
  ['solid-color', undefined, 'pixels', 'dead-pixel-hunt', { color: '#ff0000', loupe: false }],
  ['solid-color', { color: '#123456' }, 'pixels', 'dead-pixel-hunt', { color: '#123456', loupe: false }],
  ['dead-pixel-hunt', { color: '#000000', zoom: '16' }, 'pixels', 'dead-pixel-hunt', { color: '#000000', zoom: '16', loupe: true }],
  ['stuck-pixel-fixer', { rate: 20 }, 'pixels', 'stuck-pixel-fixer', { rate: 20 }],
  ['uniformity', { level: '20', zones: true }, 'uniformity-black', 'uniformity', { level: '20', zones: true }],
  ['near-black-white', { view: 'near-black' }, 'uniformity-black', 'near-black-white', { view: 'near-black' }],
  ['mura-burnin', undefined, 'uniformity-black', 'uniformity', { level: 'grey16', zones: false }],
  ['mura-burnin', { view: 3 }, 'uniformity-black', 'uniformity', { level: '50', zones: false }],
  ['mura-burnin', { view: 9 }, 'uniformity-black', 'uniformity', { level: 'blue64', zones: false }],
  ['image-retention', undefined, 'uniformity-black', 'image-retention', undefined],
  ['apl-windows', { size: '25' }, 'hdr-brightness', 'apl-windows', { size: '25' }],
  ['hdr-patterns', undefined, 'hdr-brightness', 'hdr-patterns', undefined],
  ['color-bars', undefined, 'colour-check', 'color-bars', undefined],
  ['gradients', { channel: 'grey' }, 'colour-check', 'gradients', { channel: 'grey' }],
  ['gamma-check', undefined, 'colour-check', 'gamma-check', undefined],
  ['gamut-hdr-info', undefined, 'colour-check', 'wide-colour', undefined],
  ['chart-native', { theme: 'light' }, 'sharpness-text', 'chart-native', { theme: 'light' }],
  ['edge-sharpness', undefined, 'sharpness-text', 'edge-sharpness', undefined],
  ['text-clarity', undefined, 'sharpness-text', 'text-clarity', undefined],
  ['line-pairs', undefined, 'sharpness-text', 'line-pairs', undefined],
  ['geometry', { cell: 120 }, 'geometry-reflections', 'geometry', { cell: 120 }],
  ['chromatic-aberration', { spacing: 96 }, 'geometry-reflections', 'geometry', { pattern: 'chromatic-aberration', spacing: 96 }],
  ['reflections', { shape: 'ring' }, 'geometry-reflections', 'reflections', { shape: 'ring' }],
  ['stray-light', undefined, 'geometry-reflections', 'reflections', { shape: 'stray', inverse: false }],
  ['stray-light', { variant: 'black-on-white', width: 300 }, 'geometry-reflections', 'reflections', { shape: 'stray', inverse: true, width: 300 }],
  ['fov-overlay', undefined, 'field-of-view', 'fov-overlay', undefined],
  ['fov-camera', { view: 'board' }, 'field-of-view', 'fov-camera', { view: 'board' }],
  ['pursuit', undefined, 'motion-clarity', 'pursuit', undefined],
  ['persistence', undefined, 'motion-clarity', 'persistence', undefined],
  ['sync-track', undefined, 'motion-clarity', 'sync-track', undefined],
  ['refresh-meter', undefined, 'frame-timing', 'refresh-meter', undefined],
  ['frame-skip-grid', undefined, 'frame-timing', 'frame-skip-grid', undefined],
  ['cadence-24p', undefined, 'frame-timing', 'cadence-24p', undefined],
  ['vrr-sweep', undefined, 'frame-timing', 'vrr-sweep', undefined],
  ['music-player', { filter: 'own' }, 'audio-check', 'music-player', { filter: 'own' }],
  ['audio-signals', { signal: 'pink' }, 'audio-check', 'audio-signals', { signal: 'pink' }],
  ['spl-log', undefined, 'audio-check', 'spl-log', undefined],
];

/** Old suite id and view (none = its old default). */
const SUITES: [string, string | undefined, string, string][] = [
  ['colour-check', undefined, 'colour-check', 'color-bars'],
  ['colour-check', 'gamut-hdr-info', 'colour-check', 'wide-colour'],
  ['gradients-gamma', undefined, 'colour-check', 'gradients'],
  ['gradients-gamma', 'gamma-check', 'colour-check', 'gamma-check'],
  ['glare-reflections', undefined, 'geometry-reflections', 'reflections'],
  ['glare-reflections', 'stray-light', 'geometry-reflections', 'reflections'],
  ['sharpness-geometry', undefined, 'sharpness-text', 'line-pairs'],
  ['sharpness-geometry', 'geometry', 'geometry-reflections', 'geometry'],
  ['sharpness-geometry', 'chromatic-aberration', 'geometry-reflections', 'geometry'],
  ['uniformity-black', undefined, 'uniformity-black', 'uniformity'],
  ['uniformity-black', 'mura-burnin', 'uniformity-black', 'uniformity'],
  ['frame-timing', undefined, 'frame-timing', 'refresh-meter'],
  ['motion-clarity', undefined, 'motion-clarity', 'pursuit'],
  ['audio-check', undefined, 'audio-check', 'audio-signals'],
  ['audio-check', 'music-player', 'audio-check', 'music-player'],
];

/** The reference is a suite with that view, every param exists on the view, and the view's module loads. */
async function loads(r: Ref): Promise<void> {
  const entry = byId.get(r.testId)!;
  expect(entry, r.testId).toBeTruthy();
  expect(isSuite(entry)).toBe(true);
  expect(entry.hidden).toBe(false);
  expect(entry.manifest.views).toContain(r.view);
  const view = byId.get(r.view!)!;
  const known = Object.keys(defaultParams(view.manifest.params));
  for (const [k, v] of Object.entries(r.params ?? {})) {
    expect(known, `${r.view} has param ${k}`).toContain(k);
    const spec = view.manifest.params!.find((p) => p.key === k)!;
    if (spec.type === 'select') expect(spec.options.map((o) => o.value), `${r.view}.${k}`).toContain(String(v));
  }
  expect(typeof (await view.load()).mount).toBe('function');
}

describe('old test ids', () => {
  for (const [id, params, testId, view, want] of TESTS) {
    it(`${id} ${JSON.stringify(params ?? {})} -> ${testId} / ${view}`, async () => {
      const r = resolveRef({ testId: id, ...(params ? { params } : {}) });
      expect([r.testId, r.view, r.params]).toEqual([testId, view, want]);
      const again = resolveRef(r);
      expect([again.testId, again.view, again.params]).toEqual([testId, view, want]);
      await loads(r);
      expect(entryIdOf(id)).toBe(testId);
      expect(testIdOf(id)).toBe(view);
      expect(mapToListed([id], registry)).toEqual([testId]);
      expect(sanitizeStep({ testId: id, durationSec: 5, ...(params ? { params } : {}) })).toMatchObject({ testId, view });
    });
  }
  it('the table has a test for every entry', () => {
    expect(new Set(TESTS.map((t) => t[0]))).toEqual(new Set(Object.keys(TEST_ALIASES)));
    expect(new Set(SUITES.map((t) => t[0]))).toEqual(new Set(Object.keys(SUITE_ALIASES)));
  });
});

describe('old suite ids', () => {
  for (const [id, view, testId, wantView] of SUITES) {
    it(`${id}${view ? ` / ${view}` : ''} -> ${testId} / ${wantView}`, async () => {
      const r = resolveRef({ testId: id, ...(view ? { view } : {}) });
      expect([r.testId, r.view]).toEqual([testId, wantView]);
      const again = resolveRef(r);
      expect([again.testId, again.view, again.params]).toEqual([testId, wantView, r.params]);
      await loads(r);
    });
  }
  it('params of a suite view are translated with it', () => {
    expect(resolveRef({ testId: 'glare-reflections', view: 'stray-light', params: { variant: 'black-on-white' } }).params).toEqual({ shape: 'stray', inverse: true });
    expect(resolveRef({ testId: 'uniformity-black', view: 'mura-burnin', params: { view: 4 } }).params).toEqual({ level: 'red32', zones: false });
  });
});

describe('where stored ids are read', () => {
  it('favourites and recents: replaced, order kept, no duplicates', () => {
    expect(migrateIds(['gradients-gamma', 'solid-color', 'colour-check', 'dead-pixel-hunt', 'sbs-3d', 'gone']))
      .toEqual(['colour-check', 'pixels', 'sbs-3d', 'gone']);
  });
  it('scorecard entries are read under the current test id', () => {
    const cards = parseCards([{ deviceKey: 'k', deviceName: 'n', entries: [{ id: '1', at: '2026-01-01T00:00:00Z', kind: 'note', testId: 'solid-color', data: {} }] }]);
    expect(cards[0].entries[0].testId).toBe('dead-pixel-hunt');
  });
  it('search finds old names and ids', () => {
    for (const [query, testId, view] of [
      ['solid colour', 'pixels', 'dead-pixel-hunt'], ['mura', 'uniformity-black', 'uniformity'], ['stray', 'geometry-reflections', 'reflections'],
      ['chromatic', 'geometry-reflections', 'geometry'], ['gamut', 'colour-check', 'wide-colour'],
    ]) {
      expect(searchResults(registry, query), query).toContainEqual(expect.objectContaining({ id: testId, view }));
    }
  });
  it('a search for a merged test carries the settings that show it', () => {
    expect(searchResults(registry, 'stray')[0].params).toMatchObject({ shape: 'stray' });
    expect(searchResults(registry, 'chromatic')[0].params).toEqual({ pattern: 'chromatic-aberration' });
    expect(searchResults(registry, 'solid colour')[0].params).toMatchObject({ loupe: false });
  });
  it('live param updates for an old id are translated', () => {
    expect(aliasParams('stray-light', { variant: 'white-on-black' })).toEqual({ inverse: false });
    expect(aliasParams('mura-burnin', { view: 1 })).toEqual({ level: 'grey32' });
    expect(aliasParams('solid-color', { color: '#ffffff' })).toEqual({ color: '#ffffff' });
    expect(aliasParams(undefined, { view: 1 })).toEqual({ view: 1 });
  });
});

describe('view messages from an older LAN host', () => {
  const views = (id: string) => byId.get(id)!.manifest.views!;
  it('switches, translates, or opens the entry the view moved to', () => {
    expect(viewRequest('uniformity-black', views('uniformity-black'), 'near-black-white')).toEqual({ kind: 'switch', view: 'near-black-white' });
    expect(viewRequest('uniformity-black', views('uniformity-black'), 'mura-burnin')).toEqual({ kind: 'switch', view: 'uniformity', params: { level: 'grey16', zones: false }, from: 'mura-burnin' });
    expect(viewRequest('colour-check', views('colour-check'), 'gamut-hdr-info')).toEqual({ kind: 'switch', view: 'wide-colour' });
    expect(viewRequest('sharpness-text', views('sharpness-text'), 'geometry')).toEqual({ kind: 'run', testId: 'geometry' });
    expect(viewRequest('sharpness-text', views('sharpness-text'), 'chromatic-aberration')).toEqual({ kind: 'run', testId: 'chromatic-aberration' });
    expect(viewRequest('geometry-reflections', views('geometry-reflections'), 'line-pairs')).toEqual({ kind: 'run', testId: 'line-pairs' });
    expect(viewRequest('pixels', views('pixels'), 'nonsense')).toBeNull();
  });
});

describe('catalog', () => {
  it('has 17 entries in five groups, and they are exactly the listed tests', () => {
    expect(CATALOG.map((g) => g.title)).toEqual(['Panel & colour', 'Clarity & XR', 'Motion', 'Media', 'Filming tools']);
    expect(CATALOG_IDS).toHaveLength(17);
    expect([...CATALOG_IDS].sort()).toEqual(registry.filter((e) => !e.hidden).map((e) => e.manifest.id).sort());
  });
});

vi.setConfig({ testTimeout: 20000 });

describe('oldRef: Movie player "All" for older peers', () => {
  it('refuses "All" (0.2.0 leaves test patterns out of it) and passes other playlists', () => {
    expect(oldRef('movie-player', undefined, {})).toBeNull();
    expect(oldRef('movie-player', undefined, { filter: 'all' })).toBeNull();
    expect(oldRef('movie-player', undefined, { filter: 'own' })).toBeNull();
    const shootout = oldRef('movie-player', undefined, { filter: 'movie' });
    expect(shootout?.testId).toBe('movie-player');
  });
});
