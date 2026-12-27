// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { Playlist, SyncRun } from '../types';
import { buildSyncRun, copyPlaylist, isPreset, parsePlaylists, presetPlaylist, sanitizePlaylist, totalDurationSec } from './playlist';
import { PlaylistRunner, remainingSec, type RunnerDeps, type RunnerState, type StartedRun } from './playlist-runner';
import { buildRegistry, isSuite } from '../runner/loader';

const manifests = import.meta.glob('../tests/*/*/manifest.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const modules = import.meta.glob('../tests/*/*/index.ts') as Record<string, () => Promise<unknown>>;
const registry = buildRegistry(manifests, modules, 'local', () => undefined);
const byId = new Map(registry.map((e) => [e.manifest.id, e]));
const titleOf = (id: string, view?: string): string => byId.get(view ?? id)?.manifest.title ?? id;

describe('preset', () => {
  const p = presetPlaylist();
  it('is a read-only preset of about 8 to 10 steps with slates', () => {
    expect(isPreset(p)).toBe(true);
    expect(p.steps.length).toBeGreaterThanOrEqual(8);
    expect(p.steps.length).toBeLessThanOrEqual(10);
    expect(p.steps.every((s) => s.slate !== false && s.durationSec >= 10 && s.durationSec <= 20)).toBe(true);
  });
  it('only uses tests, views and params that exist', () => {
    for (const s of p.steps) {
      const e = byId.get(s.testId);
      expect(e, s.testId).toBeTruthy();
      let target = e!;
      if (s.view) {
        expect(isSuite(e!), `${s.testId} is a suite`).toBe(true);
        expect(e!.manifest.views).toContain(s.view);
        target = byId.get(s.view)!;
      }
      const keys = new Set((target.manifest.params ?? []).map((x) => x.key));
      for (const k of Object.keys(s.params ?? {})) expect(keys.has(k), `${target.manifest.id}.${k}`).toBe(true);
    }
  });
  it('covers the requested tests', () => {
    const ids = p.steps.map((s) => s.testId + (s.view ? `:${s.view}` : ''));
    for (const want of ['pixels:dead-pixel-hunt', 'uniformity-black', 'sharpness-text:text-clarity', 'sharpness-text:chart-native', 'motion-clarity:pursuit', 'frame-timing', 'movie-player', 'audio-check']) {
      expect(ids.some((x) => x.startsWith(want)), want).toBe(true);
    }
    expect(totalDurationSec(p)).toBeGreaterThan(100);
  });
  it('copies with a new id and title', () => {
    const c = copyPlaylist(p);
    expect(c.id).not.toBe(p.id);
    expect(c.title).toBe('Shootout standard (copy)');
    expect(isPreset(c)).toBe(false);
    expect(c.steps).toEqual(p.steps);
  });
});

describe('validation', () => {
  it('drops broken playlists and clamps values', () => {
    const list = parsePlaylists(JSON.stringify([
      { id: 'a', title: 'A', steps: [{ testId: 'solid-color', durationSec: 9999 }, { testId: 5 }, { nope: 1 }], overlay: { corner: 'zz', show: 'x' }, slate: { countdownSec: 99 } },
      { id: 'a', title: 'dup', steps: [] },
      { title: 'no id', steps: [] },
      { id: 'b', steps: 'x' },
      { id: 'preset-shootout-standard', title: 'fake', steps: [] },
    ]));
    expect(list).toHaveLength(1);
    expect(list[0].steps).toHaveLength(1);
    expect(list[0].steps[0].durationSec).toBe(3600);
    expect(list[0].overlay.corner).toBe('tl');
    expect(list[0].overlay.show).toBe(true);
    expect(list[0].slate.countdownSec).toBe(10);
    expect(parsePlaylists('garbage')).toEqual([]);
  });
  it('round-trips a playlist', () => {
    const p = copyPlaylist(presetPlaylist());
    expect(sanitizePlaylist(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });
});

describe('sync run from a step', () => {
  const p = presetPlaylist();
  p.overlay.deviceLabel = 'VITURE Beast';
  it('has slate, overlay text and params', () => {
    const r = buildSyncRun(p, 5, { runId: 'r1', titleOf });
    expect(r).toMatchObject({ runId: 'r1', testId: 'motion-clarity', view: 'pursuit' });
    expect(r.params.speed).toBe('960');
    expect(r.slate).toEqual({ flash: true, beep: true, countdownSec: 3, label: 'VITURE Beast · Motion clarity (pursuit)' });
    expect(r.overlay).toEqual({ text: 'VITURE Beast · Motion clarity (pursuit)', corner: 'tl', showClock: true });
  });
  it('leaves out the slate and overlay when off', () => {
    const q: Playlist = JSON.parse(JSON.stringify(p));
    q.steps[0].slate = false;
    q.overlay.show = false;
    const r = buildSyncRun(q, 0, { runId: 'r2', titleOf });
    expect(r.slate).toBeUndefined();
    expect(r.overlay).toBeUndefined();
  });
  it('falls back to the display label and the test title', () => {
    const q: Playlist = JSON.parse(JSON.stringify(p));
    q.overlay.deviceLabel = '';
    q.steps[0].label = undefined;
    const r = buildSyncRun(q, 0, { runId: 'r3', titleOf, fallbackDeviceLabel: 'Display 2' });
    expect(r.overlay!.text).toBe(`Display 2 · ${titleOf('pixels', 'dead-pixel-hunt')}`);
  });
});

// ---- runner ------------------------------------------------------------------------------------------------------

function rig(opts: { startDelay?: number } = {}) {
  let now = 1_000_000;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let tid = 0;
  const runs: SyncRun[] = [];
  const states: RunnerState[] = [];
  const stepLogs: number[] = [];
  let stops = 0;
  const deps: RunnerDeps = {
    start: async (run) => {
      runs.push(run);
      const startAt = now + 2000;
      const r: StartedRun = { startAtWallMs: startAt, revealWallMs: startAt + 4, errorMs: 4 };
      now += opts.startDelay ?? 2000; // lanSyncRun resolves after the reveal
      return r;
    },
    stop: () => { stops++; },
    now: () => now,
    setTimeout: (fn, ms) => { timers.push({ at: now + ms, fn, id: ++tid }); return tid; },
    clearTimeout: (h) => { const i = timers.findIndex((t) => t.id === h); if (i >= 0) timers.splice(i, 1); },
    nextRunId: () => `run-${runs.length + 1}`,
    titleOf,
    onChange: (s) => states.push(s),
    onStepStarted: (l) => stepLogs.push(l.index),
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > end) break;
      timers.shift();
      now = Math.max(now, t.at);
      t.fn();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }
    now = end;
  };
  return { deps, runs, states, stepLogs, advance, timers, get stops() { return stops; }, get now() { return now; } };
}

const small = (): Playlist => ({
  ...presetPlaylist(), id: 'x', title: 'Small',
  steps: [
    { testId: 'solid-color', durationSec: 10, slate: true },
    { testId: 'text-clarity', durationSec: 0, slate: false },
    { testId: 'chart-native', durationSec: 5, slate: true },
  ],
});

describe('runner', () => {
  it('starts steps in order, timed after the slate, and waits on duration 0', async () => {
    const r = rig();
    const run = new PlaylistRunner(r.deps);
    run.start(small());
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(r.runs.map((x) => x.testId)).toEqual(['solid-color']);
    expect(run.state.index).toBe(0);
    expect(run.state.running).toBe(true);
    // step 0: slate 3+1 s, then 10 s of test, then the next step
    await r.advance(14_000 - 1);
    expect(r.runs).toHaveLength(1);
    await r.advance(1_100);
    expect(r.runs.map((x) => x.testId)).toEqual(['solid-color', 'text-clarity']);
    // step 1 waits for Next
    await r.advance(120_000);
    expect(r.runs).toHaveLength(2);
    expect(run.state.endsAtWallMs).toBeNull();
    run.next();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(r.runs.map((x) => x.testId)).toEqual(['solid-color', 'text-clarity', 'chart-native']);
    await r.advance(10_000);
    expect(run.state.finished).toBe(true);
    expect(run.state.running).toBe(false);
    expect(r.stepLogs).toEqual([0, 1, 2]);
    expect(run.log.map((l) => l.errorMs)).toEqual([4, 4, 4]);
  });
  it('previous and stop work', async () => {
    const r = rig();
    const run = new PlaylistRunner(r.deps);
    run.start(small());
    for (let i = 0; i < 5; i++) await Promise.resolve();
    run.next();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(run.state.index).toBe(1);
    run.previous();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(run.state.index).toBe(0);
    run.stop();
    expect(run.state.running).toBe(false);
    expect(r.stops).toBe(1);
    expect(r.timers).toHaveLength(0);
    await r.advance(60_000);
    expect(r.runs).toHaveLength(3);
  });
  it('a closed window ends the run without closing again', async () => {
    const r = rig();
    const run = new PlaylistRunner(r.deps);
    run.start(small());
    for (let i = 0; i < 5; i++) await Promise.resolve();
    run.windowClosed();
    expect(run.state.running).toBe(false);
    expect(r.stops).toBe(0);
    expect(r.timers).toHaveLength(0);
  });
  it('reports remaining seconds', async () => {
    const r = rig();
    const run = new PlaylistRunner(r.deps);
    run.start(small());
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const rem = remainingSec(run.state, r.now)!;
    expect(rem).toBeGreaterThan(8);
    expect(rem).toBeLessThanOrEqual(14);
  });
  it('an empty playlist reports an error', () => {
    const r = rig();
    const run = new PlaylistRunner(r.deps);
    run.start({ ...small(), steps: [] });
    expect(run.state.finished).toBe(true);
    expect(run.state.error).toMatch(/no steps/);
  });
});
