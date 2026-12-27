// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import type { MediaItem } from '../../../types';
import mod from './index';
import manifest from './manifest.json';
import { fakeItem, installFakeMediaDom, settle } from '../_shared/fakedom';
import { EMPTY_PACK_MESSAGE, HDR_OFF_MESSAGE } from '../_shared/playlist';
import { hudLines } from '../_shared/videoplayer';

const hdrItem = (id: string, tags: string[]): MediaItem => fakeItem({
  id, title: `Title ${id}`, tags,
  variants: [
    { file: `${id}-hevc.mp4`, codec: 'hevc', mime: 'video/mp4; codecs="hvc1.2.4.L153.B0"', hdr: true, bytes: 10, width: 3840, height: 2160 },
    { file: `${id}-av1.mp4`, codec: 'av1', mime: 'video/mp4; codecs="av01.0.12M.10"', hdr: true, bytes: 10 },
    { file: `${id}-sdr.mp4`, codec: 'h264', mime: 'video/mp4; codecs="avc1.640028"', hdr: false, bytes: 10 },
  ],
});
const sdrItem = (id: string, tags: string[]) => fakeItem({ id, title: `Title ${id}`, tags });

const items = [hdrItem('demo1', ['demo', 'hdr']), sdrItem('mv1', ['mv']), sdrItem('movie1', ['movie', 'reference'])];

const keyEv = (key: string) => ({ key, ctrlKey: false, metaKey: false, altKey: false }) as KeyboardEvent;

function setup(it: MediaItem[], params: Record<string, unknown> = {}, hdr = false) {
  const env = installFakeMediaDom(it, { loop: true, muted: false, volume: 0.8, idCard: true, filter: 'all', ...params }, { hdr });
  return env;
}
const video = (env: ReturnType<typeof setup>) => env.created.find((e) => e.tag === 'video')!;

describe('movie-player manifest', () => {
  it('is category media, needs audio and the pack, and exposes the documented params', () => {
    expect(manifest.id).toBe('movie-player');
    expect(manifest.category).toBe('media');
    expect(manifest.needs).toEqual(['audio', 'pack']);
    const keys = manifest.params.map((p) => p.key);
    expect(keys).toEqual(['filter', 'loop', 'muted', 'volume', 'idCard']);
    const filter = manifest.params[0] as { options: { value: string }[] };
    expect(filter.options.map((o) => o.value)).toEqual(['all', 'mv', 'movie', 'demo', 'hdr', 'sdr', 'reference', 'own']);
    expect(manifest.params.find((p) => p.key === 'muted')!.default).toBe(false);
  });
});

describe('movie-player with an empty pack', () => {
  it('shows the no-pack screen and does not crash', () => {
    const env = setup([]);
    try {
      mod.mount(env.el as any, env.ctx);
      expect(env.el.text).toContain(EMPTY_PACK_MESSAGE);
      expect(env.huds.at(-1)).toBe(EMPTY_PACK_MESSAGE);
      expect(mod.key!(keyEv('ArrowRight'))).toBe(false);
      expect(mod.gesture!('swipe-left')).toBe(false);
      mod.update!({ filter: 'mv' });
      mod.unmount();
      expect(env.el.children.length).toBe(0);
    } finally { env.restore(); }
  });
});

describe('movie-player playback', () => {
  it('plays the HDR variant when HDR is on and logs the variant choice', async () => {
    const env = setup(items, {}, true);
    try {
      mod.mount(env.el as any, env.ctx);
      await settle();
      const v = video(env);
      expect(v.src).toBe('ggxr-media://pack/demo1-hevc.mp4');
      expect(v.preload).toBe('auto');
      expect(v.loop).toBe(true);
      expect(v.muted).toBe(false);
      expect(v.volume).toBe(0.8);
      expect(v.style.cssText).toContain('object-fit:contain');
      expect(v.playCalls).toBe(1);
      const log = env.logs.find((l) => l.e === 'variant')!;
      expect(log.d).toMatchObject({ item: 'demo1', codec: 'hevc', hdr: true, hdrActive: true, sdrFallback: false });
      mod.unmount();
    } finally { env.restore(); }
  });

  it('uses the SDR fallback with a notice when HDR is off', async () => {
    const env = setup(items, {}, false);
    try {
      mod.mount(env.el as any, env.ctx);
      await settle();
      expect(video(env).src).toBe('ggxr-media://pack/demo1-sdr.mp4');
      expect(env.el.text).toContain(HDR_OFF_MESSAGE);
      expect(env.huds.at(-1)).toContain(HDR_OFF_MESSAGE);
      expect(env.logs.find((l) => l.e === 'variant')!.d).toMatchObject({ hdr: false, sdrFallback: true });
      mod.unmount();
    } finally { env.restore(); }
  });

  it('falls back to the next codec when the first cannot be decoded', async () => {
    const env = installFakeMediaDom(items, { filter: 'all' }, { hdr: true, canPlay: (m) => (m.includes('hvc1') ? '' : 'probably') });
    try {
      mod.mount(env.el as any, env.ctx);
      await settle();
      expect(video(env).src).toBe('ggxr-media://pack/demo1-av1.mp4');
      mod.unmount();
    } finally { env.restore(); }
  });

  it('steps with keys and swipes, pauses with space/tap, changes volume, toggles info', async () => {
    const env = setup(items, {}, false);
    try {
      mod.mount(env.el as any, env.ctx);
      await settle();
      const v = video(env);
      expect(mod.key!(keyEv('ArrowRight'))).toBe(true);
      await settle();
      expect(v.src).toBe('ggxr-media://pack/mv1.mp4');
      expect(mod.gesture!('swipe-left')).toBe(true);
      await settle();
      expect(v.src).toBe('ggxr-media://pack/movie1.mp4');
      expect(mod.gesture!('swipe-left')).toBe(true); // wraps
      await settle();
      expect(v.src).toBe('ggxr-media://pack/demo1-sdr.mp4');
      expect(mod.gesture!('swipe-right')).toBe(true);
      await settle();
      expect(v.src).toBe('ggxr-media://pack/movie1.mp4');
      expect(mod.key!(keyEv('ArrowLeft'))).toBe(true);
      await settle();
      expect(v.src).toBe('ggxr-media://pack/mv1.mp4');

      expect(v.paused).toBe(false);
      expect(mod.key!(keyEv(' '))).toBe(true);
      expect(v.paused).toBe(true);
      expect(mod.gesture!('tap')).toBe(true);
      expect(v.paused).toBe(false);

      mod.key!(keyEv('ArrowDown'));
      expect(v.volume).toBeCloseTo(0.75, 5);
      for (let i = 0; i < 20; i++) mod.key!(keyEv('ArrowUp'));
      expect(v.volume).toBe(1);
      for (let i = 0; i < 40; i++) mod.key!(keyEv('ArrowDown'));
      expect(v.volume).toBe(0);

      expect(mod.key!(keyEv('i'))).toBe(true);
      expect(env.el.text).toContain('dropped frames 3');
      expect(mod.key!(keyEv('x'))).toBe(false);
      expect(mod.gesture!('long-press')).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('shows the Clip card for 2 s and can disable it', async () => {
    const env = setup(items, {}, false);
    try {
      mod.mount(env.el as any, env.ctx);
      await settle();
      const card = env.created.find((e) => e.textContent === 'Clip: Title demo1')!;
      expect(card).toBeTruthy();
      expect(card.style.display).toBe('flex');
      expect(env.timers.some((t) => t.ms === 2000 && !t.cleared)).toBe(true);
      env.tick(2000);
      expect(card.style.display).toBe('none');
      mod.update!({ filter: 'all', idCard: false, loop: true, muted: false, volume: 0.8 });
      mod.key!(keyEv('ArrowRight'));
      await settle();
      expect(env.created.some((e) => e.textContent === 'Clip: Title mv1')).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('updates the HUD every second and logs playback every 5 seconds', async () => {
    const env = setup(items, {}, false);
    try {
      mod.mount(env.el as any, env.ctx);
      await settle();
      expect(env.timers.some((t) => t.ms === 1000 && !t.cleared)).toBe(true);
      for (let i = 0; i < 4; i++) env.tick(1000);
      expect(env.logs.filter((l) => l.e === 'playback').length).toBe(0);
      env.tick(1000);
      const pl = env.logs.filter((l) => l.e === 'playback');
      expect(pl.length).toBe(1);
      expect(pl[0].d).toMatchObject({ item: 'demo1', dropped: 3, total: 300 });
      expect(env.huds.at(-1)).toContain('dropped frames 3 / 300');
      mod.unmount();
    } finally { env.restore(); }
  });

  it('applies the playlist filter and the loop/mute params', async () => {
    const env = setup(items, { filter: 'mv', loop: false, muted: true, volume: 0.3 }, false);
    try {
      mod.mount(env.el as any, env.ctx);
      await settle();
      const v = video(env);
      expect(v.src).toBe('ggxr-media://pack/mv1.mp4');
      expect(v.loop).toBe(false);
      expect(v.muted).toBe(true);
      expect(v.volume).toBe(0.3);
      mod.key!(keyEv('ArrowRight'));
      await settle();
      expect(v.src).toBe('ggxr-media://pack/mv1.mp4'); // single-item list wraps onto itself
      mod.update!({ filter: 'reference', loop: true, muted: false, volume: 0.6 });
      await settle();
      expect(v.src).toBe('ggxr-media://pack/movie1.mp4');
      expect(v.loop).toBe(true);
      expect(v.volume).toBe(0.6);
      mod.update!({ filter: 'nothing' });
      expect(env.huds.at(-1)).toContain('No items match');
      mod.unmount();
    } finally { env.restore(); }
  });

  it('releases the media element and timers on unmount', async () => {
    const env = setup(items, {}, false);
    try {
      mod.mount(env.el as any, env.ctx);
      await settle();
      const v = video(env);
      mod.unmount();
      expect(v.src).toBe('');
      expect(v.paused).toBe(true);
      expect(v.loadCalls).toBeGreaterThan(0);
      expect(env.timers.filter((t) => !t.cleared && t.ms === 1000).length).toBe(0);
      expect(env.el.children.length).toBe(0);
    } finally { env.restore(); }
  });
});

describe('hudLines', () => {
  it('reports codec, resolution, HDR yes/no and dropped frames', () => {
    const base = { title: 'T', index: 0, total: 2, hdrActive: true, paused: false, volume: 0.5, muted: false, dropped: 7, totalFrames: 100 };
    const hevc = { file: 'a', codec: 'hevc', mime: '', hdr: true, bytes: 1, width: 3840, height: 2160 };
    const l = hudLines({ ...base, variant: hevc }).join('\n');
    expect(l).toContain('codec hevc');
    expect(l).toContain('3840x2160');
    expect(l).toContain('HDR: yes');
    expect(l).toContain('dropped frames 7 / 100');
    expect(hudLines({ ...base, hdrActive: false, variant: hevc }).join('\n')).toContain('HDR: no');
    expect(hudLines({ ...base, variant: { ...hevc, hdr: false } }).join('\n')).toContain('HDR: no');
    expect(hudLines({ ...base, variant: null, width: 1280, height: 720 }).join('\n')).toContain('1280x720');
  });
});
