// SPDX-License-Identifier: GPL-3.0-only
import { createCanvasTest } from '../_shared/host';
import { layoutCA, VIEW_NAMES } from './ca';
import { layoutGeometry } from './layout';

/** The chromatic aberration grid is a pattern choice; it has two views (arrows / swipe: normal and inverse). */
const isCA = (params: Record<string, unknown>): boolean => params.pattern === 'chromatic-aberration';

export default createCanvasTest({
  views: (params) => (isCA(params) ? VIEW_NAMES.length : 1),
  layout: (w, h, view, params) => (isCA(params) ? layoutCA(w, h, view, Number(params.spacing ?? 48)) : layoutGeometry(w, h, Number(params.cell ?? 60))),
  background: (view) => (view === 1 ? '#ffffff' : '#000000'),
});
