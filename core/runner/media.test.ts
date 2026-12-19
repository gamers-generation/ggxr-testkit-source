// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { filterMedia, mediaUrl } from './media';

const item = (id: string, kind: MediaItem['kind'], tags: string[], hdr: boolean[]): MediaItem => ({
  id, title: id, kind, purpose: '', tags, loop: false, licenseId: 'x',
  variants: hdr.map((h, i) => ({ file: `ggxr-media://pack/${id}-${i}.mp4`, codec: 'h264', mime: 'video/mp4', hdr: h, bytes: 1 })),
});
const items = [item('a', 'video', ['mv'], [true, false]), item('b', 'audio', ['sweep'], [false]), item('c', 'video', ['own'], [false])];

describe('media helpers', () => {
  it('filters by kind, tag and hdr', () => {
    expect(filterMedia(items).length).toBe(3);
    expect(filterMedia(items, { kind: 'video' }).map((i) => i.id)).toEqual(['a', 'c']);
    expect(filterMedia(items, { tag: 'sweep' }).map((i) => i.id)).toEqual(['b']);
    expect(filterMedia(items, { hdr: true }).map((i) => i.id)).toEqual(['a']);
    expect(filterMedia(items, { kind: 'video', hdr: false }).map((i) => i.id)).toEqual(['a', 'c']);
  });
  it('accepts a pack-relative variant file path, an id, or a ggxr-media URL', () => {
    expect(mediaUrl(items, 'a-1.mp4')).toBe('ggxr-media://pack/a-1.mp4');
    expect(mediaUrl(items, 'ggxr-media://pack/anything.mp4')).toBe('ggxr-media://pack/anything.mp4');
    expect(mediaUrl(items, 'nope.mp4')).toBe('');
    expect(mediaUrl(items, '')).toBe('');
  });
  it('resolves the first variant url or empty', () => {
    expect(mediaUrl(items, 'a')).toBe('ggxr-media://pack/a-0.mp4');
    expect(mediaUrl(items, 'nope')).toBe('');
  });
});

describe('media base override (browser client)', () => {
  it('resolves pack-relative paths against http URLs', async () => {
    const { setMediaBase } = await import('./media');
    const web: MediaItem = {
      id: 'w', title: 'w', kind: 'video', purpose: '', tags: [], loop: false, licenseId: 'x',
      variants: [{ file: 'http://h:1/media/public/dir/a%20b.mp4', codec: 'h264', mime: 'video/mp4', hdr: false, bytes: 1 }],
    };
    expect(mediaUrl([web], 'dir/a b.mp4')).toBe('');
    setMediaBase('http://h:1/media/');
    try {
      expect(mediaUrl([web], 'dir/a b.mp4')).toBe('http://h:1/media/public/dir/a%20b.mp4');
      expect(mediaUrl([web], 'w')).toBe('http://h:1/media/public/dir/a%20b.mp4');
      expect(mediaUrl([web], 'http://h:1/media/public/x.mp4')).toBe('http://h:1/media/public/x.mp4');
    } finally { setMediaBase(null); }
  });
});
