// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANDROID_LIMITS, FREE_SPACE_MARGIN, OWN_EXTENSIONS } from '../../core/media/mymedia';
import { avcC, mp4 } from '../../core/media/fixtures';
import { listTracks } from '../../core/tests/audio/music-player/index';
import { filterMedia } from '../../core/runner/media';
import { createMyMedia, fileUrl, type MyMediaNative, type NativeFile } from './my-media';
import { savedMyMedia } from './my-media-store';

const here = path.dirname(fileURLToPath(import.meta.url));
const kotlin = fs.readFileSync(path.join(here, '../android/app/src/main/java/com/gamersgeneration/ggxr/MyMediaStore.kt'), 'utf8');
const manifest = fs.readFileSync(path.join(here, '../android/app/src/main/AndroidManifest.xml'), 'utf8');

describe('Android My media', () => {
  it('has the same limits and formats in Kotlin as in the shared constants', () => {
    const mb = 1024 * 1024;
    expect(ANDROID_LIMITS).toEqual({ perFile: 200 * mb, total: 1024 * mb });
    expect(kotlin).toContain('PER_FILE_LIMIT = 200L * 1024 * 1024');
    expect(kotlin).toContain('TOTAL_LIMIT = 1024L * 1024 * 1024');
    expect(kotlin).toContain(`FREE_SPACE_MARGIN = ${FREE_SPACE_MARGIN / mb}L * 1024 * 1024`);
    const exts = [...kotlin.matchAll(/val (?:VIDEO|MUSIC) = setOf\(([^)]*)\)/g)].flatMap((m) => [...m[1].matchAll(/"(\w+)"/g)].map((x) => `.${x[1]}`));
    expect(exts.sort()).toEqual(Object.keys(OWN_EXTENSIONS).sort());
  });

  it('asks for no storage permission', () => {
    expect([...manifest.matchAll(/uses-permission android:name="([^"]+)"/g)].map((m) => m[1].split('.').pop()))
      .toEqual(['INTERNET', 'CAMERA', 'RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS']);
  });

  it('encodes file names in the URL', () => {
    expect(fileUrl('https://localhost', '/data/x/files/my-media/video/a #1?.mp4')).toBe('https://localhost/_capacitor_file_/data/x/files/my-media/video/a%20%231%3F.mp4');
  });

  it('probes the files, lists music in the Music player, saves the list for the external display, and asks before deleting', async () => {
    const video = mp4({ video: { type: 'avc1', config: avcC(100, 40), width: 640, height: 360 } });
    let files: NativeFile[] = [
      { kind: 'video', name: 'walk.mp4', path: '/f/my-media/video/walk.mp4', bytes: video.length, mtime: 1 },
      { kind: 'music', name: 'song.mp3', path: '/f/my-media/music/song.mp3', bytes: 4, mtime: 1 },
    ];
    const removed: string[] = [];
    const native: MyMediaNative = {
      list: async () => ({ files, usedBytes: files.reduce((n, f) => n + f.bytes, 0) }),
      pick: async () => ({ added: [], errors: [], cancelled: true }),
      cancel: async () => {},
      read: async (o) => ({ data: Buffer.from((o.name === 'walk.mp4' ? video : new Uint8Array(4)).subarray(o.offset, o.offset + o.length)).toString('base64') }),
      remove: async (o) => { removed.push(o.name); files = files.filter((f) => f.name !== o.name); return { removed: true }; },
      addListener: async () => ({ remove: async () => {} }),
    };
    const kv = new Map<string, string>();
    let answer = false;
    const api = createMyMedia({ native, origin: () => 'https://localhost', storage: { setItem: (k, v) => { kv.set(k, v); } }, confirm: () => answer });
    const s = await api.myMediaState();
    expect(s.dir).toBeNull();
    expect(s.entries[0].probe?.video).toMatchObject({ codec: 'h264', width: 640 });

    const saved = savedMyMedia({ getItem: (k) => kv.get(k) ?? null });
    const ctx = { mediaItems: (f?: Parameters<typeof filterMedia>[1]) => filterMedia(saved, f) };
    expect(listTracks(ctx, 'own').map((i) => i.title)).toEqual(['song']);
    expect(ctx.mediaItems({ kind: 'video' }).map((i) => i.title)).toEqual(['walk']);

    expect(await api.myMediaRemove('own:music/song.mp3')).toBe(false);
    expect(removed).toEqual([]);
    answer = true;
    expect(await api.myMediaRemove('own:music/song.mp3')).toBe(true);
    expect(removed).toEqual(['song.mp3']);
    expect(savedMyMedia({ getItem: (k) => kv.get(k) ?? null }).map((i) => i.title)).toEqual(['walk']);
  });
});
