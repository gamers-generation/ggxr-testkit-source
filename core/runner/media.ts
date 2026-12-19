// SPDX-License-Identifier: GPL-3.0-only
// Context media helpers (pure): filter the item list and resolve ids. Items arrive from main with variant files already
// rewritten to ggxr-media:// URLs.
import type { MediaItem, MediaKind } from '../types';

export interface MediaFilter { kind?: MediaKind; tag?: string; hdr?: boolean }

export function filterMedia(items: readonly MediaItem[], f: MediaFilter = {}): MediaItem[] {
  return items.filter((it) => {
    if (f.kind && it.kind !== f.kind) return false;
    if (f.tag && !it.tags.includes(f.tag)) return false;
    if (f.hdr !== undefined && !it.variants.some((v) => v.hdr === f.hdr)) return false;
    return true;
  });
}

const SCHEME = 'ggxr-media:';
/** Browser client: item files are already rewritten to http URLs. A base override makes mediaUrl() accept pack-relative
 *  paths for URLs of the form `<base>/<pack>/<path>` (e.g. `http://192.168.1.20:47820/media`). Default: ggxr-media://. */
let mediaBase: string | null = null;
export function setMediaBase(base: string | null): void { mediaBase = base ? base.replace(/\/+$/, '') : null; }
const escapeRe = (x: string): string => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const encodeRel = (rel: string): string => rel.split(/[\/]+/).filter(Boolean).map(encodeURIComponent).join('/');

/**
 * ctx.media(x): x may be an item id (-> URL of its first variant), a pack-relative variant file path (-> that variant's URL),
 * or an ggxr-media:// URL (returned unchanged). '' when nothing matches.
 */
export function mediaUrl(items: readonly MediaItem[], x: string): string {
  if (typeof x !== 'string' || x === '') return '';
  if (x.startsWith(SCHEME) || (mediaBase && x.startsWith(`${mediaBase}/`))) return x;
  const byId = items.find((it) => it.id === x);
  if (byId) return byId.variants[0]?.file ?? '';
  // Pack-relative path: match the variant whose URL is ggxr-media://<pack>/<path> (first pack in item order wins).
  const tail = `/${encodeRel(x)}`;
  for (const it of items) for (const v of it.variants) {
    const m = (mediaBase ? new RegExp(`^${escapeRe(mediaBase)}/(local|private|public|pack)(/.*)$`) : /^ggxr-media:\/\/(local|private|public|pack)(\/.*)$/).exec(v.file);
    if (m && m[2] === tail) return v.file;
  }
  return '';
}
