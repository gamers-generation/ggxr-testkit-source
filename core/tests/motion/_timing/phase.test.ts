// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { PhaseLock, elapsedSince, frameIndexAt } from './phase';
import { Mover } from '../_pursuit/math';
import pursuit from '../pursuit/index';
import { installMotionEnv } from '../_pursuit/fakeenv';
import { createFrameSkipGrid } from '../frame-skip-grid/index';
import { contentIndex } from '../cadence-24p/cadence';
import { FlashController } from '../latency-flash/flash';
import { installTimingEnv } from './testenv';

const P = 1000 / 60;
const START = 1500;

describe('phase maths', () => {
  it('elapsedSince clamps at zero and falls back to the local t0', () => {
    expect(elapsedSince(900, 1000, 0)).toBe(0);
    expect(elapsedSince(1500, 1000, 0)).toBe(500);
    expect(elapsedSince(1500, undefined, 1200)).toBe(300);
  });
  it('frameIndexAt rounds to the nearest frame', () => {
    expect(frameIndexAt(START + 10 * P + 2, START, P)).toBe(10);
    expect(frameIndexAt(START - 3 * P, START, P)).toBe(-3);
  });
  it('PhaseLock gives the same index for the same wall time whatever the mount time', () => {
    const a = new PhaseLock(START), b = new PhaseLock(START);
    a.anchor(0, 1000 + P, P, true);        // device A mounted early
    b.anchor(0, 1000 + 70 * P, P, true);   // device B mounted 69 frames later
    for (let k = 80; k < 90; k++) {
      expect(a.index(k - 1)).toBe(b.index(k - 70));
      expect(a.index(k - 1)).toBe(frameIndexAt(1000 + k * P, START, P));
    }
  });
  it('is inactive without a start time', () => {
    const p = new PhaseLock(undefined);
    expect(p.active).toBe(false);
    p.anchor(5, 10000, P, true);
    expect(p.index(5)).toBe(5);
  });
  it('Mover in phase mode is a pure function of the frame index / elapsed time', () => {
    const a = new Mover(), b = new Mover();
    a.configure({ span: 2112, speed: 960, locked: true, hz: 60 }, 0);
    b.configure({ span: 2112, speed: 960, locked: true, hz: 60 }, 5000);
    a.next(0, 1); a.next(0, 2); // A has stepped a few frames, B has not
    expect(a.next(0, 100)).toBe(b.next(0, 100));
    a.configure({ span: 2112, speed: 960, locked: false, hz: 60 }, 0);
    b.configure({ span: 2112, speed: 960, locked: false, hz: 60 }, 777);
    expect(a.next(1234.5, 74)).toBe(b.next(1234.5, 74));
    expect(a.px).toBe(Math.round((960 * 1.2345) % 2112));
  });
});

const spriteDraws = (env: ReturnType<typeof installMotionEnv>): number[] =>
  env.calls.filter((c) => c.name === 'drawImage' && c.canvas === 0 && c.args.length === 3 && (c.args[0] as any).id === 2).map((c) => c.args[1] as number);

/** A device whose first frame lands `lateFrames` frames after the shared grid origin (1000 ms); returns the last sprite x at frame `endFrame`. */
async function pursuitX(params: Record<string, unknown>, lateFrames: number, endFrame: number, startAt?: number): Promise<number> {
  const env = installMotionEnv(1920, 1080, 1, params, 60);
  try {
    env.ctx.startAtMs = startAt;
    await pursuit.mount(env.el, env.ctx);
    env.calls.length = 0;
    env.frame(P * lateFrames);
    env.run(endFrame - lateFrames, P);
    const xs = spriteDraws(env);
    pursuit.unmount();
    return xs[xs.length - 1];
  } finally { env.restore(); }
}

describe('two devices, same startAtMs, different mount times', () => {
  for (const lock of [true, false]) {
    it(`pursuit (${lock ? 'locked' : 'time-based'}) shows the object at the same x on the same frame`, async () => {
      const params = { speed: '960', lock, bg: 'black', size: 192 };
      const a = await pursuitX(params, 1, 200, START);
      const b = await pursuitX(params, 120, 200, START);
      expect(a).toBe(b);
    });
  }
  it('without startAtMs a late mount starts from its own origin (behaviour unchanged)', async () => {
    const params = { speed: '960', lock: true, bg: 'black', size: 192 };
    expect(await pursuitX(params, 1, 200)).not.toBe(await pursuitX(params, 120, 200));
  });
  it('object waits at its start position while startAtMs is in the future', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960', lock: true, bg: 'black', size: 192 }, 60);
    try {
      env.ctx.startAtMs = 1000 + 60 * P;
      await pursuit.mount(env.el, env.ctx);
      env.calls.length = 0;
      env.run(30, P);
      expect(new Set(spriteDraws(env)).size).toBe(1);
      env.run(60, P);
      expect(new Set(spriteDraws(env)).size).toBeGreaterThan(1);
      pursuit.unmount();
    } finally { env.restore(); }
  });
  it('frame-skip grid counter shows the shared frame number', async () => {
    const run = async (late: number): Promise<string> => {
      const env = installTimingEnv({ hz: 60, params: { cells: '60' } });
      try {
        env.ctx.startAtMs = START;
        const mod = createFrameSkipGrid();
        await mod.mount(env.el, env.ctx);
        env.frame(P * late);
        env.frames(300 - late, P);
        const nums = env.g.texts.filter((t) => /^\d{3}$/.test(t.s));
        mod.unmount();
        return nums[nums.length - 1].s;
      } finally { env.restore(); }
    };
    const a = await run(2);
    expect(a).toBe(await run(150));
    expect(a).toBe(String(Math.round((1000 + 300 * P - START) / P) % 1000).padStart(3, '0'));
  });
});

describe('time-based content uses only (t - t0)', () => {
  it('cadence content index with t0 = startAtMs is mount independent', () => {
    for (const t of [START + 5, START + 700, START + 12345]) {
      expect(contentIndex(t, START, 24, P)).toBe(Math.floor(((t - START + P / 2) * 24) / 1000));
    }
    expect(contentIndex(START - 500, START, 24, P)).toBe(0);
  });
  it('latency-flash schedule lands on startAt + n * interval whatever the first frame time', () => {
    const times = (firstT: number): number[] => {
      const f = new FlashController({ auto: true, intervalMs: 1000, holdMs: 100 });
      f.startAtMs = START;
      const out: number[] = [];
      for (let t = firstT; t < START + 5200; t += P) if (f.update(t).started) out.push(Math.round((t - START) / 100));
      return out;
    };
    expect(times(1100)).toEqual([0, 10, 20, 30, 40, 50]);
    expect(times(START + 2345)).toEqual([30, 40, 50]);
  });
});
