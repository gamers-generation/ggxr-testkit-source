// SPDX-License-Identifier: GPL-3.0-only
import type { MediaItem, TestModule } from '../../../types';
import { nitsFromItem } from '../_shared/playlist';
import { createVideoPlayer } from '../_shared/videoplayer';

/** Pattern items: tag 'pattern' and HDR (an HDR variant, or tagged hdr). */
export function listPatterns(all: MediaItem[]): MediaItem[] {
  return all.filter((i) => i.kind === 'video' && i.tags.includes('pattern') &&
    (i.tags.includes('hdr') || i.variants.some((v) => v.hdr)));
}

export function nitsLine(item: MediaItem): string[] {
  const n = nitsFromItem(item);
  return n.length ? [`nits: ${n.join(', ')}`] : [];
}

const mod: TestModule = createVideoPlayer({
  logName: 'hdr-patterns',
  requireHdr: true,
  overlay: false,
  listItems: (ctx) => listPatterns(ctx.mediaItems({ kind: 'video', tag: 'pattern' })),
  extra: nitsLine,
});

export default mod;
