// SPDX-License-Identifier: GPL-3.0-only
// The items of the downloaded public media pack, as last read from storage. In localStorage because the external display's
// page has no plugin bridge: same origin, so it reads the same list and plays the same files (like my-media-store.ts).
import type { MediaItem } from '../../core/types';

export const PACK_KEY = 'ggxr.publicPack.v1';

export function savedPack(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): MediaItem[] {
  try {
    const v: unknown = JSON.parse(storage?.getItem(PACK_KEY) ?? '[]');
    return Array.isArray(v) ? (v as MediaItem[]).filter((i) => typeof i?.id === 'string' && Array.isArray(i.variants)) : [];
  } catch { return []; }
}

/** The pack's items first, then what only the app itself brings. The same clip never shows twice. */
export function mergeMedia(pack: readonly MediaItem[], bundled: readonly MediaItem[]): MediaItem[] {
  const ids = new Set(pack.map((i) => i.id));
  return [...pack, ...bundled.filter((i) => !ids.has(i.id))];
}
