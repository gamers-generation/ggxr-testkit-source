// SPDX-License-Identifier: GPL-3.0-only
import { createCanvasTest } from '../_shared/host';
import { layoutSharpness } from './layout';

export default createCanvasTest({
  layout: (w, h, _v, params) => layoutSharpness(w, h, Number(params.inset ?? 2), params.theme === 'dark'),
  background: (_v, params) => (params.theme === 'dark' ? '#000000' : '#ffffff'),
  onKey(e, api) {
    if (e.key.toLowerCase() !== 'd') return false;
    api.set({ theme: api.params.theme === 'dark' ? 'light' : 'dark' });
    return true;
  },
  onGesture(g, api) {
    if (g !== 'tap') return false;
    api.set({ theme: api.params.theme === 'dark' ? 'light' : 'dark' });
    return true;
  },
});
