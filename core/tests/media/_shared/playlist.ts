// SPDX-License-Identifier: GPL-3.0-only
// Pure media-pack logic shared by the media/ and audio/ tests: filtering, stepping, variant choice.
import type { MediaItem, MediaVariant, TestContext } from '../../../types';

export const EMPTY_PACK_MESSAGE = 'No media pack found. Choose the media pack folder in the panel';
export const HDR_OFF_MESSAGE = 'Windows HDR is off: playing SDR fallback';

export const wrapIndex = (i: number, n: number): number => (n <= 0 ? 0 : ((i % n) + n) % n);

/** Step through a playlist, wrapping. Empty list stays at 0. */
export function stepPlaylist(index: number, length: number, delta: 1 | -1): number {
  return wrapIndex(index + delta, length);
}

export const hasHdrVariant = (it: MediaItem): boolean => it.variants.some((v) => v.hdr);
export const hasSdrVariant = (it: MediaItem): boolean => it.variants.some((v) => !v.hdr);

/** Filter by tag. 'all'/'' = everything; 'hdr' = tagged hdr or has an HDR variant; 'sdr' = tagged sdr or has an SDR variant and no hdr tag. */
export function filterByTag(items: MediaItem[], tag: string): MediaItem[] {
  if (!tag || tag === 'all') return items.slice();
  if (tag === 'hdr') return items.filter((i) => i.tags.includes('hdr') || hasHdrVariant(i));
  if (tag === 'sdr') return items.filter((i) => i.tags.includes('sdr') || (!i.tags.includes('hdr') && !hasHdrVariant(i)));
  return items.filter((i) => i.tags.includes(tag));
}

/** Asynchronous capability check for one variant. */
export type SupportFn = (v: MediaVariant) => boolean | Promise<boolean>;

export interface PickEnv { hdrActive: boolean; supports: SupportFn }

export interface Pick {
  variant: MediaVariant | null;
  /** True when the item has HDR variants but we are playing an SDR one because HDR is off. */
  sdrFallback: boolean;
  /** True when only an HDR variant is playable and HDR is off (will look washed out). */
  hdrOnlyWhileOff: boolean;
  message: string;
}

/** First supported variant (best first). HDR variants are skipped when HDR is not active. */
export async function pickVariant(item: MediaItem, env: PickEnv): Promise<Pick> {
  // The user's own file has one variant and its codec may be impossible to ask about in advance (a bare container
  // type): try it, and let the player's error say when it does not play. The My media list gives the codec verdict.
  const own = item.licenseId === 'own' ? item.variants[0] : undefined;
  if (own) {
    const off = own.hdr && !env.hdrActive;
    return { variant: own, sdrFallback: false, hdrOnlyWhileOff: off, message: off ? 'HDR is off on this display: this HDR file will not look right' : '' };
  }
  let sawHdr = false;
  let hdrCandidate: MediaVariant | null = null;
  for (const v of item.variants) {
    if (v.hdr) {
      sawHdr = true;
      if (!env.hdrActive) {
        if (!hdrCandidate && (await safe(env.supports, v))) hdrCandidate = v;
        continue;
      }
    }
    if (await safe(env.supports, v)) {
      const fb = sawHdr && !v.hdr && !env.hdrActive;
      return { variant: v, sdrFallback: fb, hdrOnlyWhileOff: false, message: fb ? HDR_OFF_MESSAGE : '' };
    }
  }
  if (hdrCandidate) {
    return { variant: hdrCandidate, sdrFallback: false, hdrOnlyWhileOff: true,
      message: 'Windows HDR is off and this clip has no SDR fallback: colours will look wrong' };
  }
  return { variant: null, sdrFallback: false, hdrOnlyWhileOff: false,
    message: 'No playable variant for this clip on this system' };
}

async function safe(fn: SupportFn, v: MediaVariant): Promise<boolean> {
  try { return !!(await fn(v)); } catch { return false; }
}

// ---- Real capability probing (browser) ----
interface CapsNavigator {
  mediaCapabilities?: { decodingInfo(cfg: unknown): Promise<{ supported: boolean }> };
}
export interface CanPlayLike { canPlayType(mime: string): string }

/** Build a SupportFn: prefers mediaCapabilities.decodingInfo (HDR aware), falls back to canPlayType. */
export function makeSupports(media: CanPlayLike, kind: 'video' | 'audio', nav?: CapsNavigator): SupportFn {
  const accept = (r: string) => r === 'probably' || (kind === 'audio' && r === 'maybe');
  return async (v) => {
    const mc = nav?.mediaCapabilities;
    if (mc) {
      try {
        const cfg: Record<string, unknown> = { type: 'file' };
        if (kind === 'video') {
          const video: Record<string, unknown> = {
            contentType: v.mime, width: v.width ?? 1920, height: v.height ?? 1080,
            bitrate: Math.max(1, Math.round(((v.bytes || 1e7) * 8) / 30)), framerate: v.fps ?? 30,
          };
          if (v.hdr) { video.hdrMetadataType = 'smpteSt2086'; video.colorGamut = 'rec2020'; video.transferFunction = 'pq'; }
          cfg.video = video;
        } else {
          cfg.audio = { contentType: v.mime };
        }
        const info = await mc.decodingInfo(cfg);
        return !!info.supported;
      } catch { /* fall through to canPlayType */ }
    }
    return accept(media.canPlayType(v.mime));
  };
}

/** Resolve a playable URL for a variant ('' if the shell can't find it). Tries the pack-relative file, then the item id. */
export function variantUrl(ctx: { media(id: string): string }, item: MediaItem, v: MediaVariant): string {
  return ctx.media(v.file) || ctx.media(item.id) || '';
}

/** Detect an HDR-capable, HDR-enabled display. */
export function detectHdr(ctx: TestContext): boolean {
  try {
    const mm = (globalThis as { matchMedia?: (q: string) => { matches: boolean } }).matchMedia;
    if (typeof mm === 'function') return mm('(dynamic-range: high)').matches;
  } catch { /* ignore */ }
  return !!ctx.display.hdr;
}

export const fmtDuration = (s: number | undefined): string => {
  if (!s || !isFinite(s)) return '';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/** Hold-the-line volume clamp 0..1. */
export const clampVolume = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Nit values mentioned in a title/tags, e.g. 'Clip 1000 nits', tag 'nits-4000', '10%' windows are not nits. */
export function nitsFromItem(item: { title: string; tags: string[] }): number[] {
  const out = new Set<number>();
  const re = /(\d{1,3}(?:,\d{3})+|\d{2,5})\s*nits?\b/gi;
  for (const s of [item.title, ...item.tags]) {
    for (const m of s.matchAll(re)) out.add(Number(m[1].replace(/,/g, "")));
    const t = /^nits?[-_:]?(\d{2,5})$/i.exec(s);
    if (t) out.add(Number(t[1]));
  }
  return [...out].sort((a, b) => a - b);
}
