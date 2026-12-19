// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import mod, { buildEntries, renderLive, VOLUME_NOTE } from './index';
import manifest from './manifest.json';
import { fakeItem, installFakeMediaDom, settle, type Fake } from '../../media/_shared/fakedom';
import { EMPTY_PACK_MESSAGE } from '../../media/_shared/playlist';
import { FS } from './signals';
import { peak, rms } from '../_shared/levels';

class FakeAC {
  static last: FakeAC | null = null;
  sampleRate = 48000; currentTime = 0; closed = false; resumed = 0; destination = {};
  sources: any[] = []; gains: any[] = []; opts: any;
  constructor(opts?: any) { this.opts = opts; FakeAC.last = this; }
  createBuffer(ch: number, length: number, sr: number) {
    const data = Array.from({ length: ch }, () => new Float32Array(length));
    return { numberOfChannels: ch, length, sampleRate: sr, data, copyToChannel(a: Float32Array, c: number) { data[c].set(a); } };
  }
  createBufferSource() {
    const s: any = { buffer: null, loop: false, started: null, stopped: null, connect() {}, start(t: number) { s.started = t; }, stop(t: number) { s.stopped = t; } };
    this.sources.push(s); return s;
  }
  createGain() {
    const calls: any[] = [];
    const g: any = { gain: { value: 1, calls, cancelScheduledValues() {}, setValueAtTime(v: number, t: number) { calls.push(['set', v, t]); }, linearRampToValueAtTime(v: number, t: number) { calls.push(['ramp', v, t]); } }, connect() {} };
    this.gains.push(g); return g;
  }
  resume() { this.resumed++; return Promise.resolve(); }
  close() { this.closed = true; return Promise.resolve(); }
}

const key = (k: string) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false }) as KeyboardEvent;
let env: Fake;
let savedAC: any;
beforeEach(() => { savedAC = (globalThis as any).AudioContext; (globalThis as any).AudioContext = FakeAC; FakeAC.last = null; });
afterEach(() => { if (savedAC) (globalThis as any).AudioContext = savedAC; else delete (globalThis as any).AudioContext; env?.restore(); });

const params = (o: Record<string, unknown> = {}) => ({ signal: 'channel', level: -20, sweepSec: 20, rattleSec: 20, ...o });

describe('audio-signals manifest', () => {
  it('is category audio, needs audio, level default -20', () => {
    expect(manifest.category).toBe('audio');
    expect(manifest.needs).toEqual(['audio']);
    expect(manifest.params.find((p) => p.key === 'level')!.default).toBe(-20);
  });
});

describe('audio-signals live generation', () => {
  it('does not start until asked, shows the volume note, and works with an empty pack', () => {
    env = installFakeMediaDom([], params());
    mod.mount(env.el as any, env.ctx);
    const ac = FakeAC.last!;
    expect(ac.opts.sampleRate).toBe(48000);
    expect(ac.sources.length).toBe(0);
    expect(env.el.text).toContain(VOLUME_NOTE);
    expect(VOLUME_NOTE).toContain('system volume');
    expect(env.el.text).toContain(EMPTY_PACK_MESSAGE);
    expect(env.huds.at(-1)).toContain('stopped');
    mod.unmount();
    expect(ac.closed).toBe(true);
  });

  it('starts channel ID hard-panned at the level param with a gain ramp and shows LEFT', async () => {
    env = installFakeMediaDom([], params());
    mod.mount(env.el as any, env.ctx);
    const ac = FakeAC.last!;
    expect(mod.key!(key(' '))).toBe(true);
    await settle();
    expect(ac.sources.length).toBe(1);
    const src = ac.sources[0];
    expect(src.loop).toBe(true);
    expect(src.buffer.numberOfChannels).toBe(2);
    expect(peak(src.buffer.data[1].subarray(0, 3 * FS))).toBe(0); // right silent in the LEFT segment
    expect(peak(src.buffer.data[0])).toBeLessThanOrEqual(0.999 + 1e-6);
    const calls = ac.gains[0].gain.calls;
    expect(calls[0]).toEqual(['set', 0, 0]);
    expect(calls[1][0]).toBe('ramp');
    expect(calls[1][1]).toBe(1);
    expect(calls[1][2]).toBeGreaterThan(0);
    env.tick(100);
    expect(env.el.text).toContain('LEFT');
    expect(env.el.text).toContain('-20.0 dBFS');
    ac.currentTime = 4;
    env.tick(100);
    expect(env.el.text).toContain('RIGHT');
    ac.currentTime = 7;
    env.tick(100);
    expect(env.el.text).toContain('BOTH');
    expect(env.logs.find((l) => l.e === 'signal')!.d).toMatchObject({ id: 'channel', levelDb: -20 });
    // stop ramps to zero before stopping the source
    mod.key!(key(' '));
    const last = ac.gains[0].gain.calls.at(-1);
    expect(last[0]).toBe('ramp'); expect(last[1]).toBe(0);
    expect(src.stopped).toBeGreaterThan(last[2]);
    mod.unmount();
  });

  it('pink noise buffer is calibrated to the level param, and the level is clamped below 0 dBFS', async () => {
    env = installFakeMediaDom([], params({ signal: 'pink' }));
    mod.mount(env.el as any, env.ctx);
    const ac = FakeAC.last!;
    mod.key!(key(' '));
    await settle();
    const d = ac.sources[0].buffer.data[0] as Float32Array;
    expect(Math.abs(20 * Math.log10(rms(d)) + 20)).toBeLessThan(0.2);
    mod.update!(params({ signal: 'pink', level: 12 }));
    await settle();
    const d2 = ac.sources.at(-1).buffer.data[0] as Float32Array;
    expect(20 * Math.log10(rms(d2))).toBeLessThanOrEqual(-5.8);
    expect(peak(d2)).toBeLessThanOrEqual(0.999 + 1e-6);
    for (let i = 0; i < 100; i++) mod.key!(key('ArrowUp'));
    await settle();
    expect(peak(ac.sources.at(-1).buffer.data[0])).toBeLessThanOrEqual(0.999 + 1e-6);
    expect(env.el.text).toContain('peak-limited');
    // replacing a signal ramps the old one down
    expect(ac.sources[0].stopped).not.toBeNull();
    mod.unmount();
  });

  it('steps through signals with keys and gestures, including the pack files', async () => {
    const file = fakeItem({
      id: 'sig-pink', title: 'Pink -20', kind: 'audio', tags: ['signal'], purpose: 'pink-noise',
      variants: [{ file: 'pink.opus', codec: 'opus', mime: 'audio/ogg; codecs="opus"', hdr: false, bytes: 5 }],
    });
    env = installFakeMediaDom([file], params());
    mod.mount(env.el as any, env.ctx);
    const ac = FakeAC.last!;
    expect(env.el.text).not.toContain(EMPTY_PACK_MESSAGE);
    expect(buildEntries([file]).map((e) => e.type)).toEqual(['live', 'live', 'live', 'live', 'live', 'file']);
    mod.key!(key('ArrowLeft')); // wraps to the file
    expect(env.el.text).toContain('File: Pink -20');
    mod.key!(key(' '));
    await settle();
    const el = env.created.find((e) => e.tag === 'audio' && e.src)!;
    expect(el.src).toBe('ggxr-media://pack/pink.opus');
    expect(el.playCalls).toBe(1);
    expect(el.volume).toBe(0); // fades in
    env.tick(10);
    env.tick(10); env.tick(10); env.tick(10); env.tick(10);
    expect(el.volume).toBe(1);
    mod.gesture!('swipe-left'); // wraps to channel ID, file released
    await settle();
    env.tick(10); env.tick(10); env.tick(10); env.tick(10); env.tick(10);
    expect(el.src).toBe('');
    expect(ac.sources.length).toBe(1);
    expect(mod.gesture!('swipe-right')).toBe(true);
    expect(mod.gesture!('tap')).toBe(true);
    expect(mod.gesture!('long-press')).toBe(false);
    expect(mod.key!(key('q'))).toBe(false);
    mod.unmount();
  });
});

describe('renderLive', () => {
  it('returns stereo data of the right length for every signal', () => {
    const p = { levelDb: -20, sweepSec: 5, rattleSec: 5 };
    expect(renderLive('channel', p).left.length).toBe(9 * FS);
    expect(renderLive('sweep', p).left.length).toBe(6 * FS);
    expect(renderLive('rattle', p).right.length).toBe(6 * FS);
    expect(renderLive('pink', p).left.length).toBe(10 * FS);
    expect(renderLive('polarity', p).left.length).toBe(8 * FS);
  });
});
