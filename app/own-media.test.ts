// SPDX-License-Identifier: GPL-3.0-only
// The user's own files must reach the players: audio in the Music player, video in the Movie player, both under "My media".
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanOwnFolder } from './own-media';
import { filterMedia, type MediaFilter } from '../core/runner/media';
import { listTracks } from '../core/tests/audio/music-player/index';
import { filterByTag, pickVariant } from '../core/tests/media/_shared/playlist';

let tmp = '';
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-own-'));
  fs.writeFileSync(path.join(tmp, 'song.mp3'), 'x');
  fs.writeFileSync(path.join(tmp, 'clip.mp4'), 'x');
});
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('own media reaches the players', () => {
  const ctx = () => { const items = scanOwnFolder(tmp).items; return { mediaItems: (f?: MediaFilter) => filterMedia(items, f) }; };

  it('own audio is listed by the Music player', () => {
    expect(listTracks(ctx()).map((i) => i.title)).toEqual(['song']);
  });

  it('own video is listed by the Movie player, and both sit under the "My media" filter', () => {
    const c = ctx();
    expect(c.mediaItems({ kind: 'video' }).map((i) => i.title)).toEqual(['clip']);
    expect(filterByTag(c.mediaItems(), 'own').map((i) => i.title).sort()).toEqual(['clip', 'song']);
  });

  it('an own video is tried, not refused, when its codec cannot be pre-checked', async () => {
    const clip = scanOwnFolder(tmp).items.find((i) => i.kind === 'video')!;
    // Chromium's MediaCapabilities answers "not supported" for a bare container type such as video/mp4.
    const p = await pickVariant(clip, { hdrActive: false, supports: () => false });
    expect(p.variant).not.toBeNull();
  });
});
