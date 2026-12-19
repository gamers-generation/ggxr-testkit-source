// SPDX-License-Identifier: GPL-3.0-only
import { createCanvasTest } from '../_shared/host';
import { layoutCA, VIEW_NAMES } from './layout';

export default createCanvasTest({
  views: () => VIEW_NAMES.length,
  layout: (w, h, view, params) => layoutCA(w, h, view, Number(params.spacing ?? 48)),
  background: (view) => (view === 1 ? '#ffffff' : '#000000'),
});
