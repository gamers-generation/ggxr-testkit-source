// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import mod, { CHECKER_CELL, COLORS, markerWidth } from './index';
import manifest from './manifest.json';
import { installMotionEnv } from '../_pursuit/fakeenv';
import { syncLayout } from '../_pursuit/math';

const F = 1000 / 120;

describe('sync-track manifest', () => {
  it('is a gate-free motion test with usage instructions', () => {
    expect(manifest.id).toBe('sync-track');
    expect(manifest.category).toBe('motion');
    expect(manifest.needs).toEqual(['motion']);
    expect(manifest.description).toMatch(/camera on a slider|slider/);
    expect(manifest.description).toMatch(/pursuit camera/i);
    expect(manifest.description).toMatch(/stationary/);
    expect(JSON.stringify(manifest).toLowerCase()).not.toMatch(/ufo|saucer/);
  });
  it('uses exact documented codes', () => {
    expect(COLORS.background).toBe('#000000');
    expect(COLORS.tick).toBe('#ffffff');
    expect(COLORS.grid).toBe('#00ffff');
    expect(manifest.description).toContain('(0,255,255)');
    expect(CHECKER_CELL).toBe(8);
  });
  it('marker width derives from pitch', () => {
    expect(markerWidth(96)).toBe(8);
    expect(markerWidth(8)).toBe(2);
  });
});

describe('sync-track module', () => {
  it('draws 1 px ticks exactly one pitch apart that shift by the step each frame', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960', markerPitch: 96, tickPitch: 0 }, 120);
    try {
      await mod.mount(env.el, env.ctx);
      const lay = syncLayout(1080);
      const ticksOf = () => env.calls
        .filter((c) => c.name === 'fillRect' && c.canvas === 0 && c.args[1] === lay.ticks.y && c.args[2] === 1)
        .map((c) => c.args[0] as number);
      env.calls.length = 0;
      env.frame(F);
      const a = ticksOf();
      env.calls.length = 0;
      env.frame(F);
      const b = ticksOf();
      for (let i = 1; i < a.length; i++) expect(a[i] - a[i - 1]).toBe(32);
      for (let i = 1; i < b.length; i++) expect(b[i] - b[i - 1]).toBe(32);
      expect(a.length).toBeGreaterThanOrEqual(60);
      expect(((b[0] - a[0]) % 32 + 32) % 32).toBe(8);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('fixed grid and checker rows are drawn once, not every frame', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960' }, 120);
    try {
      await mod.mount(env.el, env.ctx);
      const lay = syncLayout(1080);
      env.calls.length = 0;
      env.run(5, F);
      const touching = env.calls.filter((c) => c.name === 'fillRect' && c.canvas === 0 && (c.args[1] as number) >= lay.grid.y && (c.args[1] as number) < lay.strip + lay.checker.y + lay.checker.h && (c.args[3] as number) < 400 && (c.args[1] as number) !== lay.ticks.y);
      // only the strip background may repaint, and not on every frame
      expect(touching.length).toBeLessThanOrEqual(1);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('reports px/frame, tick phase and coincidence period', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960' }, 120);
    try {
      await mod.mount(env.el, env.ctx);
      env.run(260, F);
      const l = env.logs.filter((x) => x.event === 'sync-track');
      expect(l.length).toBeGreaterThanOrEqual(2);
      expect(l.at(-1)!.data).toMatchObject({ pxPerFrame: 8, hz: 120, speed: 960, tick: 32, markerPitch: 96 });
      expect(env.huds.at(-1)).toContain('LOCKED 8 px/frame');
      const text = env.calls.filter((c) => c.name === 'fillText').map((c) => String(c.args[0])).join('\n');
      expect(text).toContain('every 4 frames');
      mod.unmount();
    } finally { env.restore(); }
  });

  it('auto tick pitch follows the measured Hz', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960' }, 60); // reported 60 (step 16 -> tick 32)
    try {
      await mod.mount(env.el, env.ctx);
      env.run(400, F);                                                // really 120 Hz (step 8 -> tick 32)
      expect(env.huds.at(-1)).toContain('LOCKED 8 px/frame');
      mod.unmount();
    } finally { env.restore(); }
  });

  it('keys: speed, direction, lock, pause', async () => {
    const env = installMotionEnv(1920, 1080, 1, { speed: '960' }, 120);
    try {
      await mod.mount(env.el, env.ctx);
      const key = (k: string) => mod.key!({ key: k } as KeyboardEvent);
      expect(key('ArrowRight')).toBe(true);
      expect(env.huds.at(-1)).toContain('LOCKED 16 px/frame');
      expect(key('ArrowLeft')).toBe(true);
      expect(key('d')).toBe(true);
      expect(env.canvases.length).toBeGreaterThan(0);
      expect(key('l')).toBe(true);
      expect(env.huds.at(-1)).toContain('TIME-BASED');
      expect(key('x')).toBe(false);
      expect(mod.gesture!('swipe-left')).toBe(true);
      expect(mod.gesture!('tap')).toBe(true);
      expect(env.huds.at(-1)).toContain('PAUSED');
      expect(mod.gesture!('long-press')).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });
});
