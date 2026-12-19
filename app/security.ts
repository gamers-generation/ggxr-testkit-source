// SPDX-License-Identifier: GPL-3.0-only
import { session, type WebContents } from 'electron';
import { pathToFileURL } from 'node:url';

/** Lock a webContents down: no popups, no navigation away from the local renderer, no webviews. */
export function hardenWebContents(contents: WebContents, rendererDir: string): void {
  const base = pathToFileURL(rendererDir).href.replace(/\/?$/, '/');
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (e, url) => {
    if (!url.startsWith(base)) e.preventDefault();
  });
  contents.on('will-redirect', (e, url) => {
    if (!url.startsWith(base)) e.preventDefault();
  });
  contents.on('will-attach-webview', (e) => e.preventDefault());
}

/** App-wide: deny permissions and cancel every non-local request (no network from renderers). */
export function hardenSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest((details, cb) => {
    const u = details.url;
    const ok =
      u.startsWith('file:') || u.startsWith('data:') || u.startsWith('blob:') ||
      u.startsWith('ggxr-media:') || u.startsWith('devtools:') || u.startsWith('chrome-extension:');
    cb({ cancel: !ok });
  });
}
