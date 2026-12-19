// SPDX-License-Identifier: GPL-3.0-only
import { createCanvasTest } from '../_shared/host';
import { layoutGeometry } from './layout';

export default createCanvasTest({
  layout: (w, h, _v, params) => layoutGeometry(w, h, Number(params.cell ?? 60)),
});
