// SPDX-License-Identifier: GPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addToMyMedia, cleanParts, deleteFromMyMedia, ensureMyMedia, PART_SUFFIX, usedBytes } from './my-media';
import { MediaState } from './media-state';
import { rescanText } from '../core/media/mymedia';
import { avcC, mp4 } from '../core/media/fixtures';

let tmp = '';
let dir = '';
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-mine-'));
  dir = path.join(tmp, 'data', 'my-media');
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const src = (name: string, data: Uint8Array | string): string => {
  const f = path.join(tmp, name);
  fs.writeFileSync(f, data);
  return f;
};
const list = (sub: string): string[] => fs.readdirSync(path.join(dir, sub));
const LIMITS = { perFile: 100, total: 150 };

describe('My media folder', () => {
  it('is created with video, music and a README', () => {
    ensureMyMedia(dir);
    expect(fs.readdirSync(dir).sort()).toEqual(['README.txt', 'music', 'video']);
    expect(fs.readFileSync(path.join(dir, 'README.txt'), 'utf8')).toContain(dir);
  });

  it('copies files into video or music and keeps both of two with one name', async () => {
    const r = await addToMyMedia(dir, [src('clip.mp4', 'aaaa'), src('song.mp3', 'bb')]);
    expect(r).toEqual({ added: ['clip.mp4', 'song.mp3'], errors: [], cancelled: false });
    expect((await addToMyMedia(dir, [path.join(tmp, 'clip.mp4')])).added).toEqual(['clip (2).mp4']);
    expect(list('video')).toEqual(['clip (2).mp4', 'clip.mp4']);
    expect(usedBytes(dir)).toBe(10);
  });

  it('refuses files over the limits, unsupported ones and a full disk, saying the limit', async () => {
    const r = await addToMyMedia(dir, [src('big.mp4', 'x'.repeat(101)), src('a.mp4', 'x'.repeat(90)), src('b.mp4', 'x'.repeat(90)), src('c.txt', 'x')], { limits: LIMITS });
    expect(r.added).toEqual(['a.mp4']);
    expect(r.errors).toHaveLength(3);
    expect(r.errors[0]).toContain('per file');
    expect(r.errors[1]).toContain('in total');
    expect(r.errors[2]).toContain('not a supported format');
    const full = await addToMyMedia(dir, [src('d.mp3', 'x')], { free: () => 0 });
    expect(full.errors[0]).toContain('not enough free space');
  });

  it('cancel removes the temp file and leaves nothing behind', async () => {
    const abort = new AbortController();
    const r = await addToMyMedia(dir, [src('clip.mp4', new Uint8Array(4 * 1024 * 1024)), src('next.mp4', 'x')], { signal: abort.signal, onProgress: () => abort.abort() });
    expect(r).toMatchObject({ added: [], cancelled: true });
    expect(list('video')).toEqual([]);
  });

  it('clears a half copy left by a crash, and deletes only inside My media', () => {
    ensureMyMedia(dir);
    fs.writeFileSync(path.join(dir, 'video', `x.mp4${PART_SUFFIX}`), 'x');
    cleanParts(dir);
    expect(list('video')).toEqual([]);
    const outside = src('keep.mp4', 'x');
    expect(deleteFromMyMedia(dir, outside)).toBe(false);
    expect(deleteFromMyMedia(dir, path.join(dir, 'video', '..', '..', '..', 'keep.mp4'))).toBe(false);
    expect(fs.existsSync(outside)).toBe(true);
  });
});

describe('My media in the media state', () => {
  const state = (): MediaState => new MediaState({ flavor: 'public', settingsFile: path.join(tmp, 'settings.json'), env: {}, myMediaDir: dir });

  it('lists dropped files with what their headers say, and never counts a file twice', async () => {
    ensureMyMedia(dir);
    fs.writeFileSync(path.join(dir, 'video', 'walk.mp4'), mp4({ video: { type: 'avc1', config: avcC(100, 40), width: 1280, height: 720, fps: 30 } }));
    const ms = state();
    ms.reload();
    ms.addOwn(dir); // the same folder added as a linked folder
    await ms.ready();
    const items = ms.rendererItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: 'walk', tags: ['own'], durationSec: 10 });
    expect(items[0].variants[0]).toMatchObject({ codec: 'h264', width: 1280, height: 720, fps: 30, hdr: false });
    expect(items[0].variants[0].file).toMatch(/^ggxr-media:\/\/own\/[0-9a-f]+\/video\/walk\.mp4$/);
    expect(ms.myMedia()).toMatchObject({ dir, entries: [{ item: { title: 'walk' } }] });
    expect(ms.credits()).toEqual([]);

    fs.writeFileSync(path.join(dir, 'music', 'new.mp3'), 'x');
    const ids = (): { id: string }[] => ms.myMedia()!.entries.map((e) => ({ id: e.item.id }));
    const before = ids();
    ms.rescanMyMedia();
    await ms.ready();
    expect(ms.myMedia()!.entries.map((e) => e.item.title).sort()).toEqual(['new', 'walk']);
    expect(rescanText(before, ids())).toBe('Rescan done: 1 file added. 2 files in My media.');
    expect(rescanText(ids(), ids())).toBe('Rescan done: nothing new. 2 files in My media.');
    fs.rmSync(path.join(dir, 'video', 'walk.mp4'));
    const had = ids();
    ms.rescanMyMedia();
    await ms.ready();
    expect(rescanText(had, ids())).toBe('Rescan done: 1 file no longer there. 1 file in My media.');
  });
});
