// SPDX-License-Identifier: GPL-3.0-only
// The "My media" item list as last read from storage. Kept in localStorage because the external display's page is a
// second WebView without the plugin bridge: same origin, so it reads the same list and plays the same files.
import type { MediaItem } from '../../core/types';

export const MY_MEDIA_KEY = 'ggxr.myMedia.v1';

export function savedMyMedia(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): MediaItem[] {
  try {
    const v: unknown = JSON.parse(storage?.getItem(MY_MEDIA_KEY) ?? '[]');
    return Array.isArray(v) ? (v as MediaItem[]).filter((i) => i?.licenseId === 'own' && Array.isArray(i.variants)) : [];
  } catch { return []; }
}
