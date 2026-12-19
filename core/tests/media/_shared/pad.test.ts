// SPDX-License-Identifier: GPL-3.0-only
// Controller scrubbing in the shared video player (sticks) and the existing gesture routes for the pad buttons.
import { describe, expect, it } from 'vitest';
import mod from '../movie-player/index';
import { fakeItem, installFakeMediaDom, settle } from './fakedom';

const items = [fakeItem({ id: 'a' }), fakeItem({ id: 'b' })];
const stick = (o: Partial<{ lx: number; ly: number; rx: number; ry: number }>, dtSec = 0.1) => ({ lx: 0, ly: 0, rx: 0, ry: 0, dtSec, ...o });

describe('video player: controller', () => {
  it('left stick scrubs in proportion to deflection and ramps up while held', async () => {
    const env = installFakeMediaDom(items, { loop: true, filter: 'all' });
    try {
      mod.mount(env.el as never, env.ctx);
      await settle();
      const v = env.created.find((e) => e.tag === 'video')!;
      v.currentTime = 10;
      expect(mod.pad!(stick({ lx: 0.5 }))).toBe(true);
      expect(v.currentTime).toBeCloseTo(10 + 0.5 * 30 * 0.1, 5);
      v.currentTime = 10;
      mod.pad!(stick({ lx: 0 })); // release resets the ramp
      mod.pad!(stick({ lx: 1 }));
      expect(v.currentTime).toBeCloseTo(13, 4); // the ramp starts from zero again
      mod.pad!(stick({ lx: 1 }));
      expect(v.currentTime).toBeCloseTo(13 + 3 * (1 + 1 / 15), 4); // 0.1 s into the 1.5 s ramp
      v.currentTime = 10; v.duration = 1000;
      for (let i = 0; i < 20; i++) mod.pad!(stick({ lx: 1 }));
      v.duration = 1000; v.currentTime = 100;
      const before = v.currentTime;
      mod.pad!(stick({ lx: 1 }));
      expect(v.currentTime - before).toBeCloseTo(3 * 2, 4); // full ramp: 2x
      v.currentTime = 10;
      mod.pad!(stick({ lx: -1 }));
      expect(v.currentTime).toBeLessThan(10);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('right stick is a fine scrub and the position is clamped to the clip', async () => {
    const env = installFakeMediaDom(items, { loop: true, filter: 'all' });
    try {
      mod.mount(env.el as never, env.ctx);
      await settle();
      const v = env.created.find((e) => e.tag === 'video')!;
      v.currentTime = 10;
      mod.pad!(stick({ rx: 1 }));
      expect(v.currentTime).toBeCloseTo(10 + 0.2, 5);
      v.currentTime = 29.9; v.duration = 30;
      mod.pad!(stick({ lx: 1 }));
      expect(v.currentTime).toBe(30);
      v.currentTime = 0.1;
      mod.pad!(stick({ lx: -1 }));
      expect(v.currentTime).toBe(0);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('does nothing without a stick, with no items, or on a phase-locked run', async () => {
    const env = installFakeMediaDom([], { filter: 'all' });
    try {
      mod.mount(env.el as never, env.ctx);
      expect(mod.pad!(stick({ lx: 1 }))).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
    const env2 = installFakeMediaDom(items, { loop: true, filter: 'all' });
    try {
      mod.mount(env2.el as never, env2.ctx);
      await settle();
      expect(mod.pad!(stick({}))).toBe(false);
      mod.unmount();
    } finally { env2.restore(); }
  });
  it('A (tap) plays and pauses; X / B (swipe right / left) go to the previous / next clip', async () => {
    const env = installFakeMediaDom(items, { loop: true, filter: 'all' });
    try {
      mod.mount(env.el as never, env.ctx);
      await settle();
      const v = env.created.find((e) => e.tag === 'video')!;
      expect(v.paused).toBe(false);
      expect(mod.gesture!('tap')).toBe(true);
      expect(v.paused).toBe(true);
      expect(mod.gesture!('swipe-left')).toBe(true);
      await settle();
      expect(v.src).toContain('b.mp4');
      expect(mod.gesture!('swipe-right')).toBe(true);
      await settle();
      expect(v.src).toContain('a.mp4');
      mod.unmount();
    } finally { env.restore(); }
  });
});
