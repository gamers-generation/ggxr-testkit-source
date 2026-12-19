// SPDX-License-Identifier: GPL-3.0-only
import { createCanvasTest } from '../_shared/host';
import { layoutText, VIEW_NAMES } from './layout';

export default createCanvasTest({
  views: () => VIEW_NAMES.length,
  layout: (w, h, view, params) => layoutText(w, h, view, params.theme === 'dark'),
  background: (view, params) => (view === 1 || (view >= 2 && params.theme === 'dark') ? '#000000' : '#ffffff'),
  onKey(e, api) {
    if (e.key.toLowerCase() !== 't') return false;
    api.set({ theme: api.params.theme === 'dark' ? 'light' : 'dark' });
    return true;
  },
  onGesture(g, api) {
    if (g !== 'swipe-up' && g !== 'swipe-down') return false;
    api.set({ theme: api.params.theme === 'dark' ? 'light' : 'dark' });
    return true;
  },
});
