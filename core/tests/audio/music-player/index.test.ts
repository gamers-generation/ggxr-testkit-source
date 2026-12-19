// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import mod, { fadeVolume, listTracks } from './index';
import manifest from './manifest.json';
import { fakeItem, installFakeMediaDom, settle, type Fake } from '../../media/_shared/fakedom';
import { EMPTY_PACK_MESSAGE } from '../../media/_shared/playlist';

class FakeAC {
  static last: FakeAC | null = null;
  closed = false; destination = {}; data = new Float32Array(2048).fill(0.1);
  constructor() { FakeAC.last = this; }
  createMediaElementSource() { return { connect() {} }; }
  createAnalyser() { const d = this.data; return { fftSize: 2048, connect() {}, getFloatTimeDomainData(b: Float32Array) { b.set(d); } }; }
  resume() { return Promise.resolve(); }
  close() { this.closed = true; return Promise.resolve(); }
}
const key = (k: string) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false }) as KeyboardEvent;
const track = (id: string) => fakeItem({
  id, title: `Track ${id}`, kind: 'audio', tags: ['music'], purpose: 'owned-music', durationSec: 125, loop: false,
  variants: [{ file: `${id}.opus`, codec: 'opus', mime: 'audio/ogg; codecs="opus"', hdr: false, bytes: 5 }],
});
let env: Fake; let savedAC: any;
beforeEach(() => { savedAC = (globalThis as any).AudioContext; (globalThis as any).AudioContext = FakeAC; FakeAC.last = null; });
afterEach(() => { if (savedAC) (globalThis as any).AudioContext = savedAC; else delete (globalThis as any).AudioContext; env?.restore(); });

describe('music-player', () => {
  it('manifest: audio category', () => {
    expect(manifest.category).toBe('audio');
    expect(manifest.needs).toEqual(['audio', 'pack']);
  });

  it('fades in towards the volume and never exceeds it', () => {
    expect(fadeVolume(0, 0.5)).toBe(0);
    expect(fadeVolume(500, 0.5)).toBeCloseTo(0.25, 9);
    expect(fadeVolume(5000, 0.5)).toBe(0.5);
    expect(fadeVolume(5000, 3)).toBe(1);
    expect(fadeVolume(100, 0.5, 0)).toBe(0.5);
  });

  it('lists only audio items tagged music', () => {
    env = installFakeMediaDom([track('a'), fakeItem({ id: 'v', tags: ['music'] }), fakeItem({ id: 's', kind: 'audio', tags: ['signal'] })]);
    expect(listTracks(env.ctx).map((i) => i.id)).toEqual(['a']);
  });

  it('shows the no-pack state when there is no music', () => {
    env = installFakeMediaDom([], { volume: 0.5 });
    mod.mount(env.el as any, env.ctx);
    expect(env.el.text).toContain(EMPTY_PACK_MESSAGE);
    expect(env.huds.at(-1)).toBe(EMPTY_PACK_MESSAGE);
    expect(mod.key!(key('ArrowRight'))).toBe(false);
    expect(mod.gesture!('tap')).toBe(false);
    mod.unmount();
    expect(env.el.children.length).toBe(0);
  });

  it('plays, steps, pauses, meters and releases', async () => {
    env = installFakeMediaDom([track('a'), track('b')], { volume: 0.5 });
    mod.mount(env.el as any, env.ctx);
    await settle();
    const a = env.created.filter((e) => e.tag === 'audio' && e.src)[0];
    expect(a.src).toBe('ggxr-media://pack/a.opus');
    expect(a.playCalls).toBe(1);
    expect(a.volume).toBe(0); // fade-in starts silent
    // meter: constant 0.1 samples -> -20 dBFS rms and peak
    a.paused = false;
    env.tick(50);
    expect(env.el.text).toContain('RMS -20.0 dBFS');
    expect(env.el.text).toContain('peak -20.0 dBFS');
    expect(mod.key!(key('ArrowRight'))).toBe(true);
    await settle();
    const b = env.created.filter((e) => e.tag === 'audio' && e.src === 'ggxr-media://pack/b.opus')[0];
    expect(b).toBeTruthy();
    expect(a.src).toBe(''); // previous released
    expect(mod.gesture!('swipe-right')).toBe(true);
    await settle();
    expect(env.created.some((e) => e.tag === 'audio' && e.src === 'ggxr-media://pack/a.opus' && e !== a)).toBe(true);
    const cur = env.created.filter((e) => e.tag === 'audio' && e.src).at(-1)!;
    expect(mod.key!(key(' '))).toBe(true);
    expect(cur.paused).toBe(true);
    mod.key!(key('ArrowUp'));
    expect(cur.volume).toBeCloseTo(0.55, 5);
    const ac = FakeAC.last!;
    mod.unmount();
    expect(cur.src).toBe('');
    expect(ac.closed).toBe(true);
    expect(env.timers.filter((t) => !t.cleared).length).toBe(0);
  });
});
