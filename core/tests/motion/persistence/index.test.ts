// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import mod from './index';
import manifest from './manifest.json';
import { installMotionEnv } from '../_pursuit/fakeenv';

const F = 1000 / 120;

describe('persistence manifest', () => {
  it('has the flash gate because it contains the BFI views', () => {
    expect(manifest.id).toBe('persistence');
    expect(manifest.category).toBe('motion');
    expect(manifest.needs).toEqual(['motion', 'flash']);
    const bfi = manifest.params.find((p) => p.key === 'bfi') as any;
    expect(bfi.default).toBe('off');
    expect(bfi.options.map((o: any) => o.value)).toEqual(['off', 'half', 'quarter']);
    expect(JSON.stringify(manifest).toLowerCase()).not.toMatch(/ufo|saucer/);
  });
});

describe('persistence module', () => {
  it('draws 15 ships, all 5 sprite greys, and moves them by the locked step', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960' }, 120);
    try {
      await mod.mount(env.el, env.ctx);
      // main canvas = 0, sprites = 1..5
      const initial = env.calls.filter((c) => c.name === 'drawImage' && c.canvas === 0);
      expect(initial).toHaveLength(15);
      expect(new Set(initial.map((c) => (c.args[0] as any).id))).toEqual(new Set([1, 2, 3, 4, 5]));
      env.calls.length = 0;
      env.run(3, F);
      const draws = env.calls.filter((c) => c.name === 'drawImage' && c.canvas === 0);
      expect(draws).toHaveLength(45);
      const x0 = draws.slice(0, 15).map((c) => c.args[1] as number);
      const x1 = draws.slice(15, 30).map((c) => c.args[1] as number);
      x0.forEach((x, i) => {
        const d = x1[i] - x;
        expect(d === 8 || d + 2048 === 8 || d < 0).toBe(true); // 8 px, or the wrap
      });
      expect(x1.filter((x, i) => x - x0[i] === 8).length).toBeGreaterThanOrEqual(14);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('BFI half blacks out every other frame and never flashes when off', async () => {
    const full = (env: ReturnType<typeof installMotionEnv>) =>
      env.calls.filter((c) => c.name === 'fillRect' && c.canvas === 0 && c.args[0] === 0 && c.args[1] === 0 && c.args[2] === 1920 && c.args[3] === 1080);
    const off = installMotionEnv(1920, 1080, 1, { speed: '960', bfi: 'off' }, 120);
    try {
      await mod.mount(off.el, off.ctx);
      off.calls.length = 0;
      off.run(20, F);
      expect(full(off)).toHaveLength(0);
      mod.unmount();
    } finally { off.restore(); }

    const half = installMotionEnv(1920, 1080, 1, { speed: '960', bfi: 'half' }, 120);
    try {
      await mod.mount(half.el, half.ctx);
      half.calls.length = 0;
      half.run(20, F);
      expect(full(half)).toHaveLength(10);
      mod.unmount();
    } finally { half.restore(); }

    const quarter = installMotionEnv(1920, 1080, 1, { speed: '960', bfi: 'quarter' }, 120);
    try {
      await mod.mount(quarter.el, quarter.ctx);
      quarter.calls.length = 0;
      quarter.run(20, F);
      expect(full(quarter)).toHaveLength(5);
      mod.unmount();
    } finally { quarter.restore(); }
  });

  it('B cycles BFI, arrows change speed, tap pauses', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960' }, 120);
    try {
      await mod.mount(env.el, env.ctx);
      env.run(5, F);
      const key = (k: string) => mod.key!({ key: k } as KeyboardEvent);
      expect(key('b')).toBe(true);
      expect(env.huds.at(-1)).toContain('BFI 1 of 2');
      expect(key('B')).toBe(true);
      expect(env.huds.at(-1)).toContain('BFI 1 of 4');
      expect(key('b')).toBe(true);
      expect(env.huds.at(-1)).toContain('BFI off');
      expect(key('ArrowRight')).toBe(true);
      expect(env.huds.at(-1)).toContain('1920 px/s, 16 px/frame');
      expect(key('ArrowLeft')).toBe(true);
      expect(mod.gesture!('tap')).toBe(true);
      expect(env.huds.at(-1)).toContain('PAUSED');
      expect(mod.gesture!('swipe-up')).toBe(true);
      expect(mod.gesture!('long-press')).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('logs once a second with the step, Hz and speed', async () => {
    const env = installMotionEnv(3840, 2160, 1, { speed: '1920' }, 120);
    try {
      await mod.mount(env.el, env.ctx);
      env.run(260, F);
      const l = env.logs.filter((x) => x.event === 'persistence');
      expect(l.length).toBeGreaterThanOrEqual(2);
      expect(l.at(-1)!.data).toMatchObject({ pxPerFrame: 16, hz: 120, speed: 1920, bfi: 'off' });
      mod.unmount();
    } finally { env.restore(); }
  });
});
