// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  FLASH_FRAMES, SlateSequencer, beepDue, beepEnvelope, dbToGain, expectedFlashFrameT, expectedFlashPresentMs,
  flashFrameIndex, frameBits, perfToCtxTime, type SlateFrame,
} from './slate';
import { createSyncSlate } from './index';
import { installTimingEnv } from '../_timing/testenv';
import manifest from './manifest.json';

const P = 1000 / 60;

function run(seq: SlateSequencer, t0: number, frames: number, period = P): SlateFrame[] {
  const out: SlateFrame[] = [];
  for (let i = 0; i < frames; i++) out.push(seq.frame(t0 + i * period, period));
  return out;
}

describe('manifest', () => {
  it('is a motion test, needs audio but not the flash gate', () => {
    expect(manifest.id).toBe('sync-slate');
    expect(manifest.category).toBe('motion');
    expect(manifest.needs).toEqual(['audio']);
    expect(manifest.params.map((p) => p.key)).toEqual(['countdownSec', 'label', 'flash', 'beep', 'beepDb', 'holdSec']);
    expect(manifest.description).toContain('3 flashes per second');
  });
});

describe('flash frame index', () => {
  it('is the first frame at or after flashAt - period/2', () => {
    expect(flashFrameIndex(1000 + 10 * P, 1000, P)).toBe(10);
    expect(flashFrameIndex(1000 + 10 * P + 0.4 * P, 1000, P)).toBe(10);
    expect(flashFrameIndex(1000 + 10 * P + 0.6 * P, 1000, P)).toBe(11);
    expect(flashFrameIndex(500, 1000, P)).toBe(0);
  });
  it('agrees with the sequencer', () => {
    for (const offset of [0, 0.2, 0.49, 0.51, 0.9]) {
      const startAt = 2000 + offset * P;
      const seq = new SlateSequencer({ startAtMs: startAt, countdownSec: 3, holdSec: 1, flash: true });
      const fr = run(seq, 1000, 400);
      const first = fr.findIndex((f) => f.flashStarted);
      expect(first).toBe(flashFrameIndex(startAt + 3000, 1000, P));
    }
  });
});

describe('sequencer', () => {
  it('counts down 3-2-1, flashes exactly 2 frames, then counts frames, then goes black', () => {
    const seq = new SlateSequencer({ startAtMs: 2000, countdownSec: 3, holdSec: 1, flash: true });
    const fr = run(seq, 1000, 400);
    expect(fr[0].phase).toBe('wait');
    const nums = fr.filter((f) => f.phase === 'countdown').map((f) => f.countdownNumber);
    expect([...new Set(nums)]).toEqual([3, 2, 1]);
    const white = fr.filter((f) => f.white);
    expect(white).toHaveLength(FLASH_FRAMES);
    const i0 = fr.findIndex((f) => f.white);
    expect(fr[i0 + 1].white).toBe(true);
    expect(fr[i0 + 2].white).toBe(false);
    expect(fr[i0].n).toBe(0);
    expect(fr[i0 + 2].n).toBe(2);
    expect(fr[i0 + 30].n).toBe(30);
    expect(fr[i0 + 30].phase).toBe('hold');
    expect(fr.at(-1)!.phase).toBe('done');
    expect(Math.abs(1000 + i0 * P - 5000)).toBeLessThanOrEqual(P / 2);
  });
  it('countdownSec 0 flashes on the first frame', () => {
    const fr = run(new SlateSequencer({ countdownSec: 0, holdSec: 1, flash: true }), 3000, 5);
    expect(fr[0].white && fr[0].flashStarted).toBe(true);
    expect(fr.filter((f) => f.phase === 'countdown')).toHaveLength(0);
  });
  it('flash off still marks the frame and counts', () => {
    const fr = run(new SlateSequencer({ startAtMs: 1000, countdownSec: 1, holdSec: 1, flash: false }), 1000, 100);
    expect(fr.some((f) => f.white)).toBe(false);
    const i = fr.findIndex((f) => f.flashStarted);
    expect(fr[i].phase).toBe('flash');
    expect(fr[i + 5].n).toBe(5);
  });
  it('holdSec 0 never goes black', () => {
    const fr = run(new SlateSequencer({ startAtMs: 1000, countdownSec: 1, holdSec: 0, flash: true }), 1000, 600);
    expect(fr.some((f) => f.phase === 'done')).toBe(false);
    expect(fr.at(-1)!.phase).toBe('hold');
  });
  it('waits behind the cover while startAtMs is in the future', () => {
    const fr = run(new SlateSequencer({ startAtMs: 4000, countdownSec: 3, holdSec: 1, flash: true }), 1000, 100);
    expect(fr.every((f) => f.phase === 'wait')).toBe(true);
    expect(fr.every((f) => !f.white)).toBe(true);
  });
  it('skips ahead when startAtMs is slightly in the past and still flashes on time', () => {
    const seq = new SlateSequencer({ startAtMs: 1000, countdownSec: 3, holdSec: 1, flash: true });
    const fr = run(seq, 1800, 300); // 0.8 s already elapsed
    expect(fr[0].phase).toBe('countdown');
    expect(fr[0].countdownNumber).toBe(3);
    const i = fr.findIndex((f) => f.flashStarted);
    expect(Math.abs(1800 + i * P - 4000)).toBeLessThanOrEqual(P / 2);
    expect(seq.wasMissed).toBe(false);
  });
  it('skips the flash (missed) when the time passed by more than a frame', () => {
    const seq = new SlateSequencer({ startAtMs: 1000, countdownSec: 3, holdSec: 1, flash: true });
    const fr = run(seq, 4000 + 3 * P, 30);
    expect(fr.filter((f) => f.missedNow)).toHaveLength(1);
    expect(fr[0].missedNow).toBe(true);
    expect(fr.some((f) => f.white)).toBe(false);
    expect(seq.wasMissed).toBe(true);
    expect(fr[0].n).toBe(3);        // frame number still lines up with the nominal flash time
    expect(fr[10].n).toBe(13);
  });
  it('exactly one frame late is still flashed', () => {
    const seq = new SlateSequencer({ startAtMs: 1000, countdownSec: 3, holdSec: 1, flash: true });
    const fr = run(seq, 4000 + 0.99 * P, 5);
    expect(fr[0].white).toBe(true);
    expect(seq.wasMissed).toBe(false);
  });
  it('works at 240 Hz and with a 58.7 Hz period', () => {
    for (const per of [1000 / 240, 1000 / 58.7]) {
      const seq = new SlateSequencer({ startAtMs: 1500, countdownSec: 3, holdSec: 1, flash: true });
      const fr = run(seq, 1000, Math.ceil(5000 / per), per);
      expect(fr.filter((f) => f.white)).toHaveLength(2);
      expect(fr.filter((f) => f.flashStarted)).toHaveLength(1);
    }
  });
});

describe('beep maths', () => {
  it('expected flash frame / present time', () => {
    expect(expectedFlashFrameT(1000, 1000 + 10 * P, P)).toBeCloseTo(1000 + 10 * P, 6);
    expect(expectedFlashFrameT(1000 + 10 * P, 1000 + 10 * P, P)).toBeCloseTo(1000 + 10 * P, 6);
    expect(expectedFlashPresentMs(1000, 1000 + 10 * P, P)).toBeCloseTo(1000 + 11 * P, 6);
  });
  it('maps performance time to AudioContext time', () => {
    const map = { contextTime: 5, performanceMs: 10000 };
    expect(perfToCtxTime(10500, map)).toBeCloseTo(5.5, 9);
    expect(perfToCtxTime(9000, map, 5.01)).toBe(5.01);
  });
  it('envelope has 2 ms ramps inside 100 ms and the level follows dBFS', () => {
    const e = beepEnvelope(2, 0.25);
    expect(e).toHaveLength(4);
    [[2, 0], [2.002, 0.25], [2.098, 0.25], [2.1, 0]].forEach(([t, g], i) => { expect(e[i][0]).toBeCloseTo(t, 9); expect(e[i][1]).toBe(g); });
    expect(dbToGain(-12)).toBeCloseTo(0.2512, 4);
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(6)).toBe(1);
  });
  it('is due 300 ms before the flash, once, and never when missed', () => {
    const seq = new SlateSequencer({ startAtMs: 1000, countdownSec: 3, holdSec: 1, flash: true });
    const f1 = seq.frame(3600, P);
    expect(beepDue(f1, 3600, false, false)).toBe(false);
    const f2 = seq.frame(3750, P);
    expect(beepDue(f2, 3750, false, false)).toBe(true);
    expect(beepDue(f2, 3750, true, false)).toBe(false);
    const late = new SlateSequencer({ startAtMs: 1000, countdownSec: 1, holdSec: 1, flash: true });
    const m = late.frame(5000, P);
    expect(beepDue(m, 5000, false, late.wasMissed)).toBe(false);
  });
});

describe('frame bar code', () => {
  it('is 10 bits, MSB left', () => {
    expect(frameBits(0)).toEqual(new Array(10).fill(false));
    expect(frameBits(1)).toEqual([...new Array(9).fill(false), true]);
    expect(frameBits(512)).toEqual([true, ...new Array(9).fill(false)]);
    expect(frameBits(1023).every(Boolean)).toBe(true);
    expect(frameBits(1024)).toEqual(frameBits(0));
    expect(frameBits(0b1010011001).map((b) => (b ? 1 : 0)).join('')).toBe('1010011001');
  });
});

describe('module', () => {
  it('flashes white for 2 frames at the shared time, logs slate once and never faster than once', async () => {
    const env = installTimingEnv({ hz: 60, params: { countdownSec: 1, holdSec: 1, beep: false, label: 'Test glasses' } });
    try {
      env.ctx.startAtMs = 1500;
      const mod = createSyncSlate();
      await mod.mount(env.el, env.ctx);
      let whiteFrames = 0;
      for (let i = 0; i < 200; i++) {
        env.g.fills.length = 0;
        env.frame(P);
        if (env.g.fills.some((f) => f.style === '#ffffff' && f.w === 1920 && f.h === 1080)) whiteFrames++;
      }
      expect(whiteFrames).toBe(2);
      const slate = env.logsOf('slate');
      expect(slate).toHaveLength(1);
      expect(Math.abs(slate[0].flashAtMs - 2500)).toBeLessThanOrEqual(P / 2 + 1e-6);
      expect(slate[0].frameMs).toBeCloseTo(P, 1);
      expect(slate[0].beepAtCtxTime).toBeNull();
      expect(env.logsOf('slate-missed')).toHaveLength(0);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('logs slate-missed and does not flash when started too late', async () => {
    const env = installTimingEnv({ hz: 60, params: { countdownSec: 1, holdSec: 1, beep: false } });
    try {
      env.ctx.startAtMs = -4000;
      const mod = createSyncSlate();
      await mod.mount(env.el, env.ctx);
      let white = 0;
      for (let i = 0; i < 20; i++) {
        env.g.fills.length = 0;
        env.frame(P);
        if (env.g.fills.some((f) => f.style === '#ffffff' && f.w === 1920)) white++;
      }
      expect(white).toBe(0);
      expect(env.logsOf('slate-missed')).toHaveLength(1);
      expect(env.logsOf('slate')).toHaveLength(0);
      mod.unmount();
    } finally { env.restore(); }
  });
});
