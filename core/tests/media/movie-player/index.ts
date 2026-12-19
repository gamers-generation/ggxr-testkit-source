// SPDX-License-Identifier: GPL-3.0-only
import type { TestModule } from '../../../types';
import { createVideoPlayer } from '../_shared/videoplayer';

/** Playlist = every video item of the pack (filtered by tag in the shared player). */
const mod: TestModule = createVideoPlayer({
  logName: 'movie-player',
  overlay: true,
  listItems: (ctx) => ctx.mediaItems({ kind: 'video' }),
});

export default mod;
