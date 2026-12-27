// SPDX-License-Identifier: GPL-3.0-only
// The controller mapping of P5.0 section 4 on all three players, from raw pad snapshots to the player, the way the test
// window dispatches it (the Android external display forwards the same effects and stick values).
import { afterEach, describe, expect, it } from 'vitest';
import type { Gesture, MediaItem, TestModule } from '../../../types';
import movie from '../movie-player/index';
import hdr from '../hdr-patterns/index';
import music from '../../audio/music-player/index';
import { DEFAULT_CONFIG, padModeOf, stepPad, testEffects, type PadConfig, type PadTracker, type TestEffect } from '../../../runner/gamepad';
import { gestureToKey } from '../../../runner/gestures';
import { fakeItem, installFakeMediaDom, settle, type Fake, type FakeEl } from './fakedom';
import { BAR_MS, barTime } from './playbar';
import { SYNC_SEEK_MESSAGE } from './videoplayer';

const A = 0, B = 1, X = 2, Y = 3, LB = 4, RB = 5, LT = 6, RT = 7, VIEW = 8, MENU = 9, UP = 12, DOWN = 13, LEFT = 14, RIGHT = 15;

const video = (id: string, tags: string[]): MediaItem => fakeItem({ id, title: `Title ${id}`, tags, variants: [{ file: `${id}.mp4`, codec: 'h264', mime: 'video/mp4', hdr: false, bytes: 1 }] });
const audio = (id: string): MediaItem => fakeItem({ id, title: `Track ${id}`, kind: 'audio', tags: ['music'], purpose: 'owned-music', durationSec: 30, variants: [{ file: `${id}.opus`, codec: 'opus', mime: 'audio/ogg', hdr: false, bytes: 1 }] });

const PLAYERS: { id: string; mod: TestModule; tag: 'video' | 'audio'; items: MediaItem[] }[] = [
  { id: 'movie-player', mod: movie, tag: 'video', items: [video('one', ['movie']), video('two', ['demo']), video('three', ['mv'])] },
  { id: 'music-player', mod: music, tag: 'audio', items: [audio('one'), audio('two'), audio('three')] },
  { id: 'hdr-patterns', mod: hdr, tag: 'video', items: ['one', 'two', 'three'].map((i) => video(i, ['pattern', 'hdr'])) },
];

let env: Fake;
let mounted: TestModule | null = null;
afterEach(() => { mounted?.unmount(); mounted = null; env?.restore(); });

/** A controller on a player, wired like core/runner/host.ts. */
async function open(p: (typeof PLAYERS)[number], extra: { startAtMs?: number; items?: MediaItem[] } = {}) {
  env = installFakeMediaDom(extra.items ?? p.items, { filter: 'all', volume: 0.5, loop: true }, { hdr: true });
  const flashes: string[] = [];
  env.ctx.flashHud = (t) => { flashes.push(t); };
  if (extra.startAtMs !== undefined) env.ctx.startAtMs = extra.startAtMs;
  mounted = p.mod;
  p.mod.mount(env.el as never, env.ctx);
  await settle(30);
  if (extra.startAtMs !== undefined) {
    for (const e of env.created) e.fire('loadedmetadata');
    await settle(30);
  }
  const cfg: PadConfig = { ...DEFAULT_CONFIG, media: true };
  let tracker: PadTracker | null = stepPad(null, { buttons: [], axes: [] }, 0, cfg).tracker;
  let now = 0;
  let moving = false;
  const effects: TestEffect[] = [];
  const frame = (pressed: number[], axes: number[] = [0, 0, 0, 0], ms = 20): void => {
    now += ms;
    const r = stepPad(tracker, { buttons: Array.from({ length: 17 }, (_, i) => pressed.includes(i)), axes }, now, cfg);
    tracker = r.tracker;
    const a = r.analog;
    const isMoving = a.lx !== 0 || a.ly !== 0 || a.rx !== 0 || a.ry !== 0;
    if (isMoving || moving) p.mod.pad?.({ ...a, dtSec: ms / 1000 });
    moving = isMoving;
    for (const fx of testEffects(r.actions, false, padModeOf(p.id))) {
      effects.push(fx);
      if (fx.kind === 'gesture') {
        const g: Gesture = fx.gesture;
        if (p.mod.gesture?.(g) !== true) { const k = gestureToKey(g); if (k) p.mod.key?.({ key: k.key } as KeyboardEvent); }
      } else if (fx.kind === 'key') p.mod.key?.({ key: fx.key } as KeyboardEvent);
    }
  };
  const press = async (...b: number[]): Promise<void> => { frame(b); frame([]); await settle(30); };
  const stick = (x: number, y: number, side: 'l' | 'r' = 'l'): void => { frame([], side === 'l' ? [x, y, 0, 0] : [0, 0, x, y]); frame([]); };
  const el = (): FakeEl => env.created.filter((e) => e.tag === p.tag && e.src).at(-1)!;
  const name = (): string => /pack\/(\w+)\./.exec(el().src)![1];
  return { frame, press, stick, el, name, effects, flashes, text: () => env.el.text };
}

describe.each(PLAYERS)('media mapping: $id', (p) => {
  it('A plays and pauses, B is next, X previous, Y goes back', async () => {
    const h = await open(p);
    expect(h.el().paused).toBe(false);
    await h.press(A);
    expect(h.el().paused).toBe(true);
    await h.press(A);
    expect(h.el().paused).toBe(false);
    await h.press(B);
    expect(h.name()).toBe('two');
    await h.press(X);
    await h.press(X);
    expect(h.name()).toBe('three');
    await h.press(Y);
    expect(h.effects.at(-1)).toEqual({ kind: 'close' });
  });

  it('either stick and the D-pad seek in steps; up / down on a stick is 10 s; paused stays paused', async () => {
    const h = await open(p);
    await h.press(A);
    h.el().currentTime = 12;
    h.stick(1, 0);
    expect(h.el().currentTime).toBe(13);
    h.stick(-1, 0, 'r');
    expect(h.el().currentTime).toBe(12);
    h.stick(0, -1);
    expect(h.el().currentTime).toBe(22);
    h.stick(0, 1, 'r');
    expect(h.el().currentTime).toBe(12);
    await h.press(RIGHT);
    expect(h.el().currentTime).toBe(13);
    await h.press(LEFT);
    expect(h.el().currentTime).toBe(12);
    expect(h.el().paused).toBe(true);
    await h.press(A);
    h.stick(1, 0);
    expect(h.el().paused).toBe(false);
  });

  it('holding repeats and speeds up, and clamps at both ends; a diagonal picks one axis', async () => {
    const h = await open(p);
    h.el().currentTime = 0;
    for (let i = 0; i < 20; i++) h.frame([], [1, 0, 0, 0]); // 400 ms: one step only
    expect(h.el().currentTime).toBe(1);
    for (let i = 0; i < 250; i++) h.frame([], [1, 0, 0, 0]);
    expect(h.el().currentTime).toBeCloseTo(29.9, 5);
    h.frame([]);
    for (let i = 0; i < 300; i++) h.frame([LEFT]);
    expect(h.el().currentTime).toBe(0);
    h.frame([]);
    h.el().currentTime = 15;
    h.stick(0.9, -0.8);
    expect(h.el().currentTime).toBe(16);
    h.stick(0.6, -0.9);
    expect(h.el().currentTime).toBe(26);
  });

  it('D-pad up / down change the volume; LT, View and Menu do not move the media', async () => {
    const h = await open(p);
    env.tick(50); // music: the fade-in is over at the first volume change
    await h.press(UP);
    expect(h.el().volume).toBeCloseTo(0.55, 5);
    await h.press(DOWN);
    await h.press(DOWN);
    expect(h.el().volume).toBeCloseTo(0.45, 5);
    const at = h.el().currentTime;
    for (const b of [LT, VIEW, MENU, RT]) await h.press(b);
    expect(h.el().currentTime).toBe(at);
    expect(h.effects.slice(-3).map((e) => e.kind)).toEqual(['swap', 'menu', 'hud']); // View swaps, RT is info
  });

  it('a synced run is not sought, and says so', async () => {
    const h = await open(p, { startAtMs: 0 });
    const at = h.el().currentTime;
    h.stick(1, 0);
    h.stick(0, -1);
    await h.press(RIGHT);
    expect(h.el().currentTime).toBe(at);
    expect(h.text() + h.flashes.join('\n')).toContain(SYNC_SEEK_MESSAGE);
  });
});

describe('playback bar', () => {
  it.each(PLAYERS.slice(0, 2))('$id shows title and position for 2 s after input', async (p) => {
    const h = await open(p);
    h.el().currentTime = 5;
    h.stick(1, 0);
    expect(h.text()).toContain('0:06 / 0:30');
    const bar = env.created.find((e) => e.style.cssText?.includes('flex-direction:column;gap:6px'))!;
    expect(bar.style.display).toBe('flex');
    env.tick(BAR_MS);
    expect(bar.style.display).toBe('none');
  });
  it('reads 0:00 at the start and ? for an unknown length', () => {
    expect(barTime(0, 30)).toBe('0:00 / 0:30');
    expect(barTime(75, NaN)).toBe('1:15 / ?');
  });
  it('HDR patterns: nothing is drawn over the pattern, the HUD shows it', async () => {
    const h = await open(PLAYERS[2]);
    const before = env.created.length;
    h.el().currentTime = 5;
    h.stick(1, 0);
    expect(h.flashes.at(-1)).toContain('0:06 / 0:30');
    expect(env.created.length).toBe(before);
  });
});

describe('Movie player playlists', () => {
  const items = [video('film', ['movie']), video('pq', ['pattern', 'hdr']), video('cad', ['pattern', 'cadence']), video('clip', ['demo'])];
  it('"All" has no test patterns or reference signals; LB / RB step through the playlists that have something', async () => {
    const h = await open(PLAYERS[0], { items });
    const seen = [h.name()];
    await h.press(X);
    seen.push(h.name());
    expect(seen.sort()).toEqual(['clip', 'film']);
    await h.press(RB); // all -> movie (mv is empty)
    expect(env.ctx.params.filter).toBe('movie');
    expect(h.name()).toBe('film');
    await h.press(LB);
    expect(env.ctx.params.filter).toBe('all');
    await h.press(LB); // wraps to the last non-empty one, skipping "reference" and "my media"
    expect(env.ctx.params.filter).toBe('sdr');
  });
});
