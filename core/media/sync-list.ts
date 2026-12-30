// SPDX-License-Identifier: GPL-3.0-only
// LAN sync with "My media": files are never sent, so every device plays its own copy. The host adds its playlist
// (pack items by id, the user's own files by title only) to the run's params; each device lines its items up with that
// list, so clip N is the same clip everywhere, and a device without a copy says which title is missing.
import type { MediaItem, MediaKind } from '../types';
import { filterByTag } from '../tests/media/_shared/playlist';

export const SYNC_LIST_PARAM = 'syncList';
/** The run must stay well under the LAN message limit (256 kB). */
export const SYNC_LIST_MAX = 300;
export const MISSING_TAG = 'missing';

export interface SyncEntry { id?: string; title: string; own?: true }

const PLAYERS: Record<string, { kind: MediaKind; tag?: string }> = {
  'movie-player': { kind: 'video' },
  'music-player': { kind: 'audio', tag: 'music' },
};

/** Host side: `params` with the playlist attached, or unchanged when the list holds none of the host's own files. */
export function withSyncList(testId: string, params: Record<string, unknown>, items: readonly MediaItem[]): Record<string, unknown> {
  const player = PLAYERS[testId];
  if (!player) return params;
  const filter = typeof params.filter === 'string' ? params.filter : 'all';
  const list = filterByTag(items.filter((i) => i.kind === player.kind && (!player.tag || i.tags.includes(player.tag))), filter);
  if (!list.some((i) => i.licenseId === 'own')) return params;
  const entries: SyncEntry[] = list.slice(0, SYNC_LIST_MAX).map((i) => (i.licenseId === 'own' ? { title: i.title.slice(0, 200), own: true } : { id: i.id, title: i.title.slice(0, 200) }));
  return { ...params, [SYNC_LIST_PARAM]: entries };
}

export function readSyncList(params: Record<string, unknown>): SyncEntry[] | null {
  const raw = params[SYNC_LIST_PARAM];
  if (!Array.isArray(raw)) return null;
  const out = raw.slice(0, SYNC_LIST_MAX).filter((e): e is SyncEntry => typeof e === 'object' && e !== null && typeof (e as SyncEntry).title === 'string');
  return out.length ? out : null;
}

export const missingMessage = (title: string): string =>
  `This device has no copy of "${title}".\n\nLAN sync does not send My media files. Add the file to My media in the app on this device; a browser page cannot hold one.`;

/** Device side: this device's item for every entry of the host's list, in the host's order; a placeholder where it has none. */
export function alignToHost(local: readonly MediaItem[], list: readonly SyncEntry[], kind: MediaKind): MediaItem[] {
  const used = new Set<MediaItem>();
  const title = (s: string): string => s.slice(0, 200).toLowerCase();
  return list.map((e, i) => {
    const hit = e.own
      ? local.find((m) => m.licenseId === 'own' && !used.has(m) && title(m.title) === title(e.title))
      : local.find((m) => m.id === e.id);
    if (hit) { used.add(hit); return hit; }
    return { id: `missing:${i}`, title: e.title, kind, purpose: 'missing', tags: [MISSING_TAG], loop: false, variants: [], licenseId: 'own' };
  });
}

export const isMissing = (item: MediaItem): boolean => item.tags.includes(MISSING_TAG);
