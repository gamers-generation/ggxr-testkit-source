// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import type { MediaItem } from '../../../types';
import mod, { listPatterns, nitsLine } from './index';
import manifest from './manifest.json';
import { fakeItem, installFakeMediaDom, settle } from '../_shared/fakedom';
import { EMPTY_PACK_MESSAGE } from '../_shared/playlist';

const hdrV = (id: string) => ({ file: `${id}-hevc.mp4`, codec: 'hevc', mime: 'video/mp4; codecs="hvc1.2.4.L153.B0"', hdr: true, bytes: 10 });
const sdrV = (id: string) => ({ file: `${id}-sdr.mp4`, codec: 'h264', mime: 'video/mp4; codecs="avc1.640028"', hdr: false, bytes: 10 });
const pat = (id: string, title: string, withSdr: boolean, tags: string[] = ['pattern', 'hdr']): MediaItem =>
  fakeItem({ id, title, tags, variants: withSdr ? [hdrV(id), sdrV(id)] : [hdrV(id)] });

const ramp = pat('pat-hdr-pq-ramp', 'PQ ramp', true);
const clip = pat('pat-hdr-clip-steps', 'Clipping steps 100 to 10,000 nits', false, ['pattern', 'hdr', 'nits-1000']);
const peak = pat('pat-hdr-peak-10', 'Peak window 10%', true);
const mv = fakeItem({ id: 'mv1', tags: ['mv'] });
const key = (k: string) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false }) as KeyboardEvent;

describe('hdr-patterns manifest', () => {
  it('is category hdr and needs hdr and the pack', () => {
    expect(manifest.id).toBe('hdr-patterns');
    expect(manifest.category).toBe('hdr');
    expect(manifest.needs).toEqual(['hdr', 'pack']);
  });
});

describe('listPatterns / nitsLine', () => {
  it('keeps only HDR pattern videos', () => {
    const sdrPattern = fakeItem({ id: 's', tags: ['pattern'] });
    expect(listPatterns([ramp, mv, sdrPattern, clip]).map((i) => i.id)).toEqual(['pat-hdr-pq-ramp', 'pat-hdr-clip-steps']);
  });
  it('reads nit values from title and tags', () => {
    expect(nitsLine(clip)).toEqual(['nits: 1000, 10000']);
    expect(nitsLine(peak)).toEqual([]);
  });
});

describe('hdr-patterns with an empty pack', () => {
  it('shows the no-pack screen', () => {
    const env = installFakeMediaDom([], {}, { hdr: true });
    try {
      mod.mount(env.el as any, env.ctx);
      expect(env.el.text).toContain(EMPTY_PACK_MESSAGE);
      expect(mod.key!(key('ArrowRight'))).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('shows the no-pack screen when the pack has videos but no patterns', () => {
    const env = installFakeMediaDom([mv], {}, { hdr: true });
    try {
      mod.mount(env.el as any, env.ctx);
      expect(env.el.text).toContain(EMPTY_PACK_MESSAGE);
      mod.unmount();
    } finally { env.restore(); }
  });
});

describe('hdr-patterns with HDR active', () => {
  it('plays the HDR variant, steps with keys/swipes and shows nits in the HUD only', async () => {
    const env = installFakeMediaDom([ramp, clip, peak, mv], { loop: true, muted: true, volume: 0.8 }, { hdr: true });
    try {
      mod.mount(env.el as any, env.ctx);
      await settle();
      const v = env.created.find((e) => e.tag === 'video')!;
      expect(v.src).toBe('ggxr-media://pack/pat-hdr-pq-ramp-hevc.mp4');
      expect(v.muted).toBe(true);
      mod.key!(key('ArrowRight'));
      await settle();
      expect(v.src).toBe('ggxr-media://pack/pat-hdr-clip-steps-hevc.mp4');
      expect(env.huds.at(-1)).toContain('nits: 1000, 10000');
      // nothing is drawn over the pattern: no card, no overlay text containing the title or nits
      expect(env.el.text).not.toContain('nits');
      expect(env.el.text).not.toContain('Clipping');
      expect(env.created.some((e) => e.textContent.startsWith('Clip:'))).toBe(false);
      mod.gesture!('swipe-left');
      await settle();
      expect(v.src).toBe('ggxr-media://pack/pat-hdr-peak-10-hevc.mp4');
      mod.gesture!('swipe-right');
      await settle();
      expect(v.src).toBe('ggxr-media://pack/pat-hdr-clip-steps-hevc.mp4');
      mod.unmount();
      expect(v.src).toBe('');
    } finally { env.restore(); }
  });
});

describe('hdr-patterns with HDR off', () => {
  it('shows the warning with instructions and does not play until acknowledged', async () => {
    const env = installFakeMediaDom([ramp, clip], { loop: true, muted: true, volume: 0.8 }, { hdr: false });
    try {
      mod.mount(env.el as any, env.ctx);
      await settle();
      const v = env.created.find((e) => e.tag === 'video')!;
      expect(v.src).toBe('');
      expect(v.playCalls).toBe(0);
      expect(env.el.text).toContain('Windows Settings > System > Display');
      expect(env.el.text).toContain('Use HDR');
      // Enter acknowledges: pattern with SDR fallback plays it
      expect(mod.key!(key('Enter'))).toBe(true);
      await settle();
      expect(v.src).toBe('ggxr-media://pack/pat-hdr-pq-ramp-sdr.mp4');
      expect(env.logs.filter((l) => l.e === 'variant').at(-1)!.d).toMatchObject({ hdr: false, sdrFallback: true });
      // next pattern has no SDR fallback: warning again, nothing playing
      mod.key!(key('ArrowRight'));
      await settle();
      expect(v.src).toBe('');
      expect(env.el.text).toContain('no SDR fallback');
      mod.unmount();
    } finally { env.restore(); }
  });
  it('tap also acknowledges', async () => {
    const env = installFakeMediaDom([ramp], {}, { hdr: false });
    try {
      mod.mount(env.el as any, env.ctx);
      await settle();
      expect(mod.gesture!('tap')).toBe(true);
      await settle();
      expect(env.created.find((e) => e.tag === 'video')!.src).toContain('sdr.mp4');
      mod.unmount();
    } finally { env.restore(); }
  });
});
