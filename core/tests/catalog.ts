// SPDX-License-Identifier: GPL-3.0-only
// The test list: 17 entries in five groups, in display order (16 without a touchscreen: see core/tests/touch.ts). Ids are test or suite ids (a suite's views are in its
// manifest). The sidebar and the launcher render from this.

export interface CatalogGroup { key: string; title: string; ids: readonly string[] }

export const CATALOG: readonly CatalogGroup[] = [
  { key: 'panel-colour', title: 'Panel & colour', ids: ['pixels', 'uniformity-black', 'hdr-brightness', 'colour-check', 'touch-test'] },
  { key: 'clarity-xr', title: 'Clarity & XR', ids: ['sharpness-text', 'geometry-reflections', 'field-of-view', 'sbs-3d', 'dimming-steps'] },
  { key: 'motion', title: 'Motion', ids: ['motion-clarity', 'frame-timing'] },
  { key: 'media', title: 'Media', ids: ['movie-player', 'audio-check'] },
  { key: 'filming', title: 'Filming tools', ids: ['patch-sequencer', 'latency-flash', 'sync-slate'] },
];

export const CATALOG_IDS: readonly string[] = CATALOG.flatMap((g) => g.ids);
