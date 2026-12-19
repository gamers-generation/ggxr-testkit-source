// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import type { MediaItem, MediaVariant } from '../../../types';
import {
  clampVolume, detectHdr, EMPTY_PACK_MESSAGE, filterByTag, HDR_OFF_MESSAGE, makeSupports, nitsFromItem,
  pickVariant, stepPlaylist, variantUrl, wrapIndex,
} from './playlist';
import { fakeItem } from './fakedom';

const V = (codec: string, hdr: boolean, mime = `video/mp4; codecs="${codec}"`): MediaVariant =>
  ({ file: `${codec}${hdr ? '-hdr' : ''}.mp4`, codec, mime, hdr, bytes: 1e6, width: 3840, height: 2160, fps: 60 });

const hevcHdr = V('hevc', true, 'video/mp4; codecs="hvc1.2.4.L153.B0"');
const av1Hdr = V('av1', true, 'video/mp4; codecs="av01.0.12M.10"');
const h264 = V('h264', false, 'video/mp4; codecs="avc1.640028"');
const item = (variants: MediaVariant[]): MediaItem => fakeItem({ id: 'x', variants });
const only = (...codecs: string[]) => (v: MediaVariant) => codecs.includes(v.codec);

describe('pickVariant', () => {
  it('picks the first supported HDR variant when HDR is on', async () => {
    const p = await pickVariant(item([hevcHdr, av1Hdr, h264]), { hdrActive: true, supports: only('hevc', 'av1', 'h264') });
    expect(p.variant).toBe(hevcHdr);
    expect(p.sdrFallback).toBe(false);
    expect(p.message).toBe('');
  });
  it('falls to the next codec when the first is unsupported', async () => {
    const p = await pickVariant(item([hevcHdr, av1Hdr, h264]), { hdrActive: true, supports: only('av1', 'h264') });
    expect(p.variant).toBe(av1Hdr);
  });
  it('uses the SDR fallback and says so when HDR is off', async () => {
    const p = await pickVariant(item([hevcHdr, av1Hdr, h264]), { hdrActive: false, supports: only('hevc', 'av1', 'h264') });
    expect(p.variant).toBe(h264);
    expect(p.sdrFallback).toBe(true);
    expect(p.message).toBe(HDR_OFF_MESSAGE);
    expect(HDR_OFF_MESSAGE).toBe('Windows HDR is off: playing SDR fallback');
  });
  it('does not claim a fallback for an SDR-only clip', async () => {
    const p = await pickVariant(item([h264]), { hdrActive: false, supports: only('h264') });
    expect(p.variant).toBe(h264);
    expect(p.sdrFallback).toBe(false);
    expect(p.message).toBe('');
  });
  it('flags an HDR-only clip played with HDR off', async () => {
    const p = await pickVariant(item([hevcHdr]), { hdrActive: false, supports: only('hevc') });
    expect(p.variant).toBe(hevcHdr);
    expect(p.hdrOnlyWhileOff).toBe(true);
    expect(p.message).toContain('no SDR fallback');
  });
  it('returns null when nothing is playable, and survives a throwing probe', async () => {
    const none = await pickVariant(item([hevcHdr, h264]), { hdrActive: true, supports: () => false });
    expect(none.variant).toBeNull();
    const boom = await pickVariant(item([h264]), { hdrActive: true, supports: () => { throw new Error('x'); } });
    expect(boom.variant).toBeNull();
    const empty = await pickVariant(item([]), { hdrActive: true, supports: () => true });
    expect(empty.variant).toBeNull();
  });
  it('accepts async probes', async () => {
    const p = await pickVariant(item([hevcHdr, h264]), { hdrActive: true, supports: async (v) => v.codec === 'h264' });
    expect(p.variant).toBe(h264);
  });
});

describe('makeSupports', () => {
  it('prefers MediaCapabilities and passes HDR hints', async () => {
    const seen: any[] = [];
    const nav = { mediaCapabilities: { decodingInfo: async (c: any) => { seen.push(c); return { supported: c.video.hdrMetadataType === 'smpteSt2086' }; } } };
    const media = { canPlayType: () => '' };
    const s = makeSupports(media, 'video', nav);
    expect(await s(hevcHdr)).toBe(true);
    expect(seen[0].video).toMatchObject({ contentType: hevcHdr.mime, hdrMetadataType: 'smpteSt2086', colorGamut: 'rec2020', transferFunction: 'pq', width: 3840, height: 2160 });
    expect(await s(h264)).toBe(false);
    expect(seen[1].video.hdrMetadataType).toBeUndefined();
  });
  it('falls back to canPlayType === probably when MediaCapabilities is absent or throws', async () => {
    const media = { canPlayType: (m: string) => (m.includes('avc1') ? 'probably' : m.includes('hvc1') ? 'maybe' : '') };
    expect(await makeSupports(media, 'video')(h264)).toBe(true);
    expect(await makeSupports(media, 'video')(hevcHdr)).toBe(false); // 'maybe' is not enough for video
    const bad = { mediaCapabilities: { decodingInfo: async () => { throw new Error('nope'); } } };
    expect(await makeSupports(media, 'video', bad)(h264)).toBe(true);
  });
  it('accepts maybe for audio and uses the audio config', async () => {
    const media = { canPlayType: () => 'maybe' };
    expect(await makeSupports(media, 'audio')({ ...h264, mime: 'audio/wav' })).toBe(true);
    const seen: any[] = [];
    const nav = { mediaCapabilities: { decodingInfo: async (c: any) => { seen.push(c); return { supported: true }; } } };
    await makeSupports(media, 'audio', nav)({ ...h264, mime: 'audio/ogg; codecs="opus"' });
    expect(seen[0]).toEqual({ type: 'file', audio: { contentType: 'audio/ogg; codecs="opus"' } });
  });
});

describe('playlist filtering and stepping', () => {
  const items = [
    fakeItem({ id: 'a', tags: ['mv', 'sdr'] }),
    fakeItem({ id: 'b', tags: ['demo', 'hdr'], variants: [hevcHdr, h264] }),
    fakeItem({ id: 'c', tags: ['movie', 'reference'] }),
    fakeItem({ id: 'd', tags: ['demo'], variants: [av1Hdr] }),
  ];
  const ids = (xs: MediaItem[]) => xs.map((i) => i.id);
  it('filters by tag', () => {
    expect(ids(filterByTag(items, 'all'))).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(filterByTag(items, ''))).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(filterByTag(items, 'mv'))).toEqual(['a']);
    expect(ids(filterByTag(items, 'demo'))).toEqual(['b', 'd']);
    expect(ids(filterByTag(items, 'reference'))).toEqual(['c']);
    expect(ids(filterByTag(items, 'nothing'))).toEqual([]);
  });
  it('hdr/sdr filters also look at variants', () => {
    expect(ids(filterByTag(items, 'hdr'))).toEqual(['b', 'd']);
    expect(ids(filterByTag(items, 'sdr'))).toEqual(['a', 'c']);
  });
  it('steps and wraps', () => {
    expect(stepPlaylist(0, 4, 1)).toBe(1);
    expect(stepPlaylist(3, 4, 1)).toBe(0);
    expect(stepPlaylist(0, 4, -1)).toBe(3);
    expect(stepPlaylist(0, 0, 1)).toBe(0);
    expect(wrapIndex(-5, 3)).toBe(1);
  });
});

describe('helpers', () => {
  it('clamps volume', () => {
    expect(clampVolume(2)).toBe(1);
    expect(clampVolume(-1)).toBe(0);
    expect(clampVolume(NaN)).toBe(0);
    expect(clampVolume(0.4)).toBe(0.4);
  });
  it('extracts nit values from title and tags only', () => {
    expect(nitsFromItem({ title: 'Clipping steps 1000 nits', tags: ['pattern', 'nits-4000', 'nits:100'] })).toEqual([100, 1000, 4000]);
    expect(nitsFromItem({ title: 'Peak window 10%', tags: ['pattern'] })).toEqual([]);
    expect(nitsFromItem({ title: '10,000 nits', tags: [] })).toEqual([10000]);
  });
  it('variantUrl prefers the file and falls back to the item id', () => {
    const it0 = fakeItem({ id: 'clip' });
    const v = it0.variants[0];
    expect(variantUrl({ media: (id) => `u:${id}` }, it0, v)).toBe('u:clip.mp4');
    expect(variantUrl({ media: (id) => (id === 'clip' ? 'by-id' : '') }, it0, v)).toBe('by-id');
    expect(variantUrl({ media: () => '' }, it0, v)).toBe('');
  });
  it('detectHdr uses matchMedia, else the display flag', () => {
    const g = globalThis as any;
    const saved = g.matchMedia;
    try {
      g.matchMedia = (q: string) => ({ matches: q === '(dynamic-range: high)' });
      expect(detectHdr({ display: { hdr: false } } as any)).toBe(true);
      g.matchMedia = () => ({ matches: false });
      expect(detectHdr({ display: { hdr: true } } as any)).toBe(false);
      delete g.matchMedia;
      expect(detectHdr({ display: { hdr: true } } as any)).toBe(true);
    } finally { if (saved) g.matchMedia = saved; else delete g.matchMedia; }
  });
  it('has the documented empty-pack text', () => {
    expect(EMPTY_PACK_MESSAGE).toBe('No media pack found. Choose the media pack folder in the panel');
  });
});
