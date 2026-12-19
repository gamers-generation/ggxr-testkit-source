// SPDX-License-Identifier: GPL-3.0-only
import { createCanvasTest } from '../_shared/host';
import { layoutLinePairs, VIEW_NAMES } from './layout';

export default createCanvasTest({
  views: () => VIEW_NAMES.length,
  layout: (w, h, view) => layoutLinePairs(w, h, view),
});
