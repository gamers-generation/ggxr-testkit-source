// SPDX-License-Identifier: GPL-3.0-only
import type { TestModule } from '../../../types';
import { createVideoPlayer } from '../_shared/videoplayer';
import manifest from './manifest.json';

const playlists = manifest.params.find((p) => p.key === 'filter')?.options ?? [];

/** Playlist = every video item of the pack (filtered by tag in the shared player). */
const mod: TestModule = createVideoPlayer({
  logName: 'movie-player',
  overlay: true,
  playlists,
  notInAll: ['pattern'], // HDR test patterns and reference signals have their own tests
  listItems: (ctx) => ctx.mediaItems({ kind: 'video' }),
});

export default mod;
