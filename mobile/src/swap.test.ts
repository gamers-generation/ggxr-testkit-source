// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { BLOCKS, measuringBlock, planAndroidSwap } from '../../app/swap-logic';
import { testEffects, DEFAULT_CONFIG } from '../../core/runner/gamepad';
import { launcherEffects, outputActions } from './launcher-pad';
import { parseFromOutput, parseToOutput, encodeMsg } from './output-protocol';
import { LocalScorecard } from './scores';
import { androidBlocks, phoneOnly, type AndroidSwapState } from './swap';

const idle: AndroidSwapState = { modePending: false, powerRunning: false, gateUp: false, dialogOpen: false, testBusy: null };

describe('android swap blocks', () => {
  it('is free when nothing is going on', () => expect(androidBlocks(idle)).toEqual([]));
  it('blocks each state with its reason', () => {
    const m = measuringBlock('latency');
    expect(androidBlocks({ ...idle, modePending: true })).toEqual([BLOCKS.mode]);
    expect(androidBlocks({ ...idle, powerRunning: true })).toEqual([BLOCKS.power]);
    expect(androidBlocks({ ...idle, testBusy: m })).toEqual([m]);
    expect(androidBlocks({ ...idle, dialogOpen: true })).toEqual([BLOCKS.dialog]);
  });
  it('the warning cannot be skipped by swapping', () => {
    const plan = planAndroidSwap({ running: 'local', external: true, preferPhone: true, blocks: androidBlocks({ ...idle, gateUp: true }) });
    expect(plan).toEqual({ ok: false, block: BLOCKS.gate });
  });
  it('keeps a phone-only file on the phone', () => {
    expect(phoneOnly({ testId: 'movie-player', params: {}, resume: { item: 'own-1', localOnly: true } })).toBe(true);
    expect(phoneOnly({ testId: 'movie-player', params: {}, resume: { item: 'x', localOnly: false } })).toBe(false);
  });
});

describe('controller', () => {
  it('Select swaps from the launcher and from a test on the external display', () => {
    expect(DEFAULT_CONFIG.bindings.swap).toBe(8);
    expect(launcherEffects(['swap'])).toEqual([{ kind: 'swap' }]);
    expect(outputActions(testEffects(['swap'], false), { suite: null, stepView: () => null })).toEqual([{ kind: 'swap' }]);
  });
});

describe('output messages for a swap', () => {
  it('carries view settings and position to the other screen', () => {
    const msg = { t: 'run', testId: 'movie-player', params: {}, viewParams: { a: { b: 1 } }, resume: { item: 'x', time: 4 } } as const;
    expect(parseToOutput(encodeMsg(msg))).toEqual(msg);
    expect(parseToOutput(JSON.stringify({ t: 'snapshot' }))).toEqual({ t: 'snapshot' });
    expect(parseToOutput(JSON.stringify({ t: 'run', testId: 'a', params: {}, resume: 3 }))).toBeNull();
  });
  it('returns a checked snapshot and busy state', () => {
    const snap = { testId: 'a', params: { k: 1 }, view: 'b' };
    expect(parseFromOutput(encodeMsg({ t: 'snapshot', snap }))).toEqual({ t: 'snapshot', snap });
    expect(parseFromOutput(JSON.stringify({ t: 'snapshot', snap: null }))).toEqual({ t: 'snapshot', snap: null });
    expect(parseFromOutput(JSON.stringify({ t: 'snapshot', snap: { testId: '../x', params: {} } }))).toBeNull();
    expect(parseFromOutput(encodeMsg({ t: 'busy', block: BLOCKS.countdown }))).toEqual({ t: 'busy', block: BLOCKS.countdown });
    expect(parseFromOutput(JSON.stringify({ t: 'busy', block: { code: 'x' } }))).toBeNull();
  });
});

describe('scorecard filing across a swap', () => {
  it('files what was measured before with the old screen and later results with the new one', () => {
    const kv = new Map<string, string>();
    let where: 'local' | 'output' = 'output';
    const scores = new LocalScorecard({ getItem: (k) => kv.get(k) ?? null, setItem: (k, v) => void kv.set(k, v) },
      () => ({ label: where, name: where, pixels: { width: 1920, height: 1080 } }));
    scores.push('spl', { device: 'x', db: 70 }); // held back: still waiting when the swap starts
    scores.flush(); // the swap flushes before it changes the target
    where = 'local';
    scores.push('score:fov', { hDeg: 40 });
    const kinds = (n: string) => scores.all().find((c) => c.deviceName === n)?.entries.map((e) => e.kind);
    expect(kinds('output')).toEqual(['spl']);
    expect(kinds('local')).toEqual(['fov']);
  });
});
