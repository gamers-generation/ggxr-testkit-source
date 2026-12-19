// SPDX-License-Identifier: GPL-3.0-only
import { createCanvasTest, loadImage } from '../_shared/host';
import { layoutNative } from './layout';
// `?inline` embeds the real badge PNG as a data: URL (allowed by the renderer CSP img-src).
import badgeUrl from '../../../assets/gg_badge.png?inline';

export default createCanvasTest({
  layout: (w, h, _view, params) => layoutNative(w, h, params.theme === 'dark'),
  background: (_v, params) => (params.theme === 'dark' ? '#000000' : '#ffffff'),
  async load() {
    return { badge: await loadImage(badgeUrl) };
  },
  onKey(e, api) {
    if (e.key.toLowerCase() !== 'd') return false;
    api.set({ theme: api.params.theme === 'dark' ? 'light' : 'dark' });
    return true;
  },
  onGesture(g, api) {
    if (g !== 'tap' && g !== 'swipe-left' && g !== 'swipe-right') return false;
    api.set({ theme: api.params.theme === 'dark' ? 'light' : 'dark' });
    return true;
  },
});
