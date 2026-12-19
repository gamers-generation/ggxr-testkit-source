// SPDX-License-Identifier: GPL-3.0-only
declare const __GGXR_FLAVOR__: 'local' | 'public';

interface Window {
  ggxr: import('../app/shared').GgxrApi;
}
