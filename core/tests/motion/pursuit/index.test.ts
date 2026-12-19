// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import mod, { objectGeometry } from './index';
import manifest from './manifest.json';
import { installMotionEnv } from '../_pursuit/fakeenv';

const FRAME_120 = 1000 / 120;

/** x positions of the pre-rendered badge sprite draws (sprite canvas is the 3rd canvas created). */
function spriteXs(env: ReturnType<typeof installMotionEnv>): number[] {
  return env.calls
    .filter((c) => c.name === 'drawImage' && c.canvas === 0 && c.args.length === 3 && (c.args[0] as any).id === 2)
    .map((c) => c.args[1] as number);
}

describe('pursuit manifest', () => {
  it('is a motion test that needs motion but not flash', () => {
    expect(manifest.id).toBe('pursuit');
    expect(manifest.category).toBe('motion');
    expect(manifest.needs).toContain('motion');
    expect(manifest.needs).not.toContain('flash');
  });
  it('offers 480/960/1920/custom and all five backgrounds', () => {
    const speed = manifest.params.find((p) => p.key === 'speed') as any;
    expect(speed.options.map((o: any) => o.value)).toEqual(['480', '960', '1920', 'custom']);
    const bg = manifest.params.find((p) => p.key === 'bg') as any;
    expect(bg.options.map((o: any) => o.value)).toEqual(['black', 'grey', 'checker', 'photo', 'text']);
    expect(manifest.params.find((p) => p.key === 'lock')!.default).toBe(true);
  });
  it('does not use the forbidden names', () => {
    expect(JSON.stringify(manifest).toLowerCase()).not.toMatch(/ufo|testufo|saucer/);
  });
});

describe('objectGeometry', () => {
  it('centres the object above the strip and clamps the size', () => {
    const g = objectGeometry(1920, 1080, 192);
    expect(g).toEqual({ size: 192, y: Math.round((1020 - 192) / 2), pathH: 1020, span: 2112 });
    expect(objectGeometry(1920, 1080, 5000).size).toBe(816);
    expect(objectGeometry(1920, 1080, 1).size).toBe(16);
  });
});

describe('pursuit module', () => {
  it('locked: moves exactly 8 px per frame at 960 px/s on 120 Hz, logs once a second', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960', lock: true, bg: 'checker', size: 192 }, 120);
    try {
      await mod.mount(env.el, env.ctx);
      expect(env.canvases[0].width).toBe(1920);
      expect(env.canvases[0].height).toBe(1080);
      env.calls.length = 0;
      env.run(30, FRAME_120);
      const xs = spriteXs(env);
      expect(xs).toHaveLength(30);
      for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBe(8);
      env.run(300, FRAME_120);
      const log = env.logs.filter((l) => l.event === 'pursuit');
      expect(log.length).toBeGreaterThanOrEqual(2);
      expect(log.at(-1)!.data).toEqual({ pxPerFrame: 8, hz: 120, speed: 960 });
      expect(env.huds.at(-1)).toContain('120.00 Hz');
      mod.unmount();
    } finally { env.restore(); }
  });

  it('wraps through the left edge with whole-pixel positions', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '1920', lock: true, bg: 'black', size: 200 }, 60);
    try {
      await mod.mount(env.el, env.ctx);
      env.calls.length = 0;
      env.run(100, 1000 / 60); // 32 px/frame, span 2120 -> wraps after ~66 frames
      const xs = spriteXs(env);
      expect(xs.every(Number.isInteger)).toBe(true);
      expect(xs.some((x, i) => i > 0 && x < xs[i - 1])).toBe(true);
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(-200);
      expect(Math.max(...xs)).toBeLessThan(1920);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('re-locks to the measured Hz when the display reports the wrong one', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960', lock: true }, 60);
    try {
      await mod.mount(env.el, env.ctx);
      env.run(400, FRAME_120); // actually 120 Hz
      env.calls.length = 0;
      env.run(40, FRAME_120);
      const xs = spriteXs(env);
      expect(xs[1] - xs[0]).toBe(8);
      const strip = env.calls.filter((c) => c.name === 'fillText').map((c) => String(c.args[0])).join('\n');
      expect(strip).toContain('WARNING');
      expect(strip).toContain('120.00');
      mod.unmount();
    } finally { env.restore(); }
  });

  it('time-based mode follows rAF timestamps', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960', lock: false, size: 200 }, 60);
    try {
      await mod.mount(env.el, env.ctx);
      env.calls.length = 0;
      env.run(61, 1000 / 60);
      const xs = spriteXs(env);
      expect(xs[0]).toBe(-200);                 // first frame, motion time 0
      expect(xs.at(-1)).toBe(760);              // 960 px in 1 s
      env.calls.length = 0;
      env.frame(500);                           // a 0.5 s stall: position still follows the clock
      expect(spriteXs(env)[0]).toBe(760 + 480);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('keys change speed and background, tap pauses', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960', bg: 'checker' }, 120);
    try {
      await mod.mount(env.el, env.ctx);
      const key = (k: string) => mod.key!({ key: k } as KeyboardEvent);
      expect(key('ArrowRight')).toBe(true);
      env.run(5, FRAME_120);
      expect(env.huds.at(-1)).toContain('1920 px/s');
      expect(key('ArrowLeft')).toBe(true);
      expect(key('ArrowLeft')).toBe(true);
      expect(env.huds.at(-1)).toContain('480 px/s');
      expect(key('ArrowDown')).toBe(true);
      expect(env.huds.at(-1)).toContain('bg photo');
      expect(key('ArrowUp')).toBe(true);
      expect(key('ArrowUp')).toBe(true);
      expect(env.huds.at(-1)).toContain('bg grey');
      expect(key('l')).toBe(true);
      expect(env.huds.at(-1)).toContain('TIME-BASED');
      expect(key('x')).toBe(false);

      env.run(3, FRAME_120);
      expect(mod.gesture!('tap')).toBe(true);
      env.calls.length = 0;
      env.run(10, FRAME_120);
      expect(spriteXs(env)).toHaveLength(0);
      expect(env.huds.at(-1)).toContain('PAUSED');
      expect(mod.gesture!('tap')).toBe(true);
      env.calls.length = 0;
      env.run(3, FRAME_120);
      expect(spriteXs(env)).toHaveLength(3);

      expect(mod.gesture!('swipe-left')).toBe(true);
      expect(env.huds.at(-1)).toContain('960 px/s');
      expect(mod.gesture!('swipe-up')).toBe(true);
      expect(mod.gesture!('long-press')).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('tracking aid draws a line pair; logs missed frames', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960', tracking: true }, 120);
    try {
      await mod.mount(env.el, env.ctx);
      env.run(300, FRAME_120);
      env.calls.length = 0;
      env.run(1, FRAME_120);
      // per frame: 2 line segments x (black + white) = 4 fillRects
      expect(env.calls.filter((c) => c.name === 'fillRect' && c.canvas === 0 && (c.args[2] as number) <= 4)).toHaveLength(4);
      env.run(1, FRAME_120 * 3);
      const missed = env.logs.filter((l) => l.event === 'missed');
      expect(missed).toHaveLength(1);
      expect((missed[0].data as any).skipped).toBe(2);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('ignores the startup hitch: no missed log and no Hz skew in the first 1000 ms', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960' }, 120);
    try {
      await mod.mount(env.el, env.ctx);
      env.run(38, FRAME_120);
      env.frame(33); env.frame(25);               // hitch at frames ~39-40
      env.run(400, FRAME_120);
      expect(env.logs.filter((l) => l.event === 'missed')).toHaveLength(0);
      expect(env.huds.at(-1)).toContain('120.00 Hz');
      env.frame(FRAME_120 * 3);                   // a real drop after the grace period is still logged
      expect(env.logs.filter((l) => l.event === 'missed')).toHaveLength(1);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('unmount stops the clock and removes the canvas', async () => {
    const env = installMotionEnv(1920, 1080, 1, {}, 60);
    try {
      await mod.mount(env.el, env.ctx);
      mod.unmount();
      expect(env.canvases[0].removed).toBe(true);
      const n = env.calls.length;
      env.run(5, 16.7);
      expect(env.calls.length).toBe(n);
    } finally { env.restore(); }
  });
});
