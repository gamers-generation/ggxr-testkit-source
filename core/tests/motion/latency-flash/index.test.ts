// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  FlashController, MIN_INTERVAL_MS, RAPID_MIN_INTERVAL_MS, clampInterval, cornerRect, minGapMs,
} from './flash';
import { createLatencyFlash } from './index';
import { installTimingEnv } from '../_timing/testenv';
import manifest from './manifest.json';

describe('rate clamp', () => {
  it('never allows an interval under 500 ms unless rapid', () => {
    expect(clampInterval(100, false)).toBe(MIN_INTERVAL_MS);
    expect(clampInterval(499, false)).toBe(500);
    expect(clampInterval(500, false)).toBe(500);
    expect(clampInterval(2500, false)).toBe(2500);
    expect(clampInterval(100, true)).toBe(RAPID_MIN_INTERVAL_MS);
    expect(clampInterval(10, true)).toBe(RAPID_MIN_INTERVAL_MS);
    expect(clampInterval(250, true)).toBe(250);
  });
  it('handles bad input', () => {
    expect(clampInterval('abc', false)).toBe(1000);
    expect(clampInterval(undefined, true)).toBe(1000);
    expect(clampInterval(1e9, false)).toBe(60000);
    expect(minGapMs(false)).toBe(500);
    expect(minGapMs(true)).toBe(100);
  });
});

describe('FlashController manual triggers', () => {
  it('starts on the next frame after a request and reports it once', () => {
    const f = new FlashController();
    expect(f.update(1000)).toEqual({ white: false, started: false, rejected: false });
    f.request();
    expect(f.update(1016)).toEqual({ white: true, started: true, rejected: false });
    expect(f.update(1033).started).toBe(false);
    expect(f.update(1033).white).toBe(true);
    expect(f.update(1200)).toMatchObject({ white: false, started: false });
    expect(f.count).toBe(1);
  });
  it('drops requests faster than 2 Hz', () => {
    const f = new FlashController();
    f.request(); expect(f.update(1000).started).toBe(true);
    f.request(); expect(f.update(1050)).toMatchObject({ started: false, rejected: true });
    f.request(); expect(f.update(1400)).toMatchObject({ started: false, rejected: true });
    f.request(); expect(f.update(1500).started).toBe(true);
    expect(f.count).toBe(2);
    expect(f.rejectedCount).toBe(2);
  });
  it('spamming every frame for 10 s gives at most 2 per second', () => {
    const f = new FlashController();
    const starts: number[] = [];
    for (let t = 0; t < 10000; t += 1000 / 60) { f.request(); if (f.update(t).started) starts.push(t); }
    expect(starts.length).toBeLessThanOrEqual(20);
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(500);
  });
  it('rapid mode allows up to 10 per second and no more', () => {
    const f = new FlashController({ rapid: true });
    const starts: number[] = [];
    for (let t = 0; t < 5000; t += 1000 / 120) { f.request(); if (f.update(t).started) starts.push(t); }
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(100);
    expect(starts.length).toBeGreaterThan(30);
    expect(starts.length).toBeLessThanOrEqual(51);
  });
  it('caps the white hold at half the allowed gap', () => {
    expect(new FlashController({ holdMs: 1000 }).holdMs()).toBe(250);
    expect(new FlashController({ holdMs: 1000, rapid: true }).holdMs()).toBe(50);
    expect(new FlashController({ holdMs: 100 }).holdMs()).toBe(100);
    expect(new FlashController({ holdMs: 1000, auto: true, intervalMs: 4000 }).holdMs()).toBe(1000);
  });
});

describe('FlashController schedule', () => {
  function run(opts: ConstructorParameters<typeof FlashController>[0], seconds: number, dt = 1000 / 60) {
    const f = new FlashController(opts);
    const starts: number[] = [];
    for (let t = 0; t < seconds * 1000; t += dt) if (f.update(t).started) starts.push(t);
    return starts;
  }
  it('flashes once per interval', () => {
    const s = run({ auto: true, intervalMs: 1000 }, 10);
    expect(s.length).toBeGreaterThanOrEqual(9);
    expect(s.length).toBeLessThanOrEqual(10);
    for (let i = 1; i < s.length; i++) expect(Math.abs(s[i] - s[i - 1] - 1000)).toBeLessThan(20);
  });
  it('an interval under 500 ms is clamped to 500 without rapid', () => {
    const s = run({ auto: true, intervalMs: 50 }, 10, 1000 / 120);
    expect(s.length).toBeLessThanOrEqual(20);
    for (let i = 1; i < s.length; i++) expect(s[i] - s[i - 1]).toBeGreaterThanOrEqual(499);
  });
  it('rapid allows a 100 ms interval', () => {
    const s = run({ auto: true, intervalMs: 100, rapid: true }, 5, 1000 / 240);
    expect(s.length).toBeGreaterThan(40);
    for (let i = 1; i < s.length; i++) expect(s[i] - s[i - 1]).toBeGreaterThanOrEqual(99);
  });
  it('turning rapid off re-clamps the interval', () => {
    const f = new FlashController({ auto: true, intervalMs: 100, rapid: true });
    expect(f.options.intervalMs).toBe(100);
    f.setOptions({ rapid: false });
    expect(f.options.intervalMs).toBe(500);
  });
  it('does not burst after a long stall', () => {
    const f = new FlashController({ auto: true, intervalMs: 1000 });
    let n = 0;
    for (let t = 0; t < 1100; t += 16) if (f.update(t).started) n++;
    for (const t of [9000, 9016, 9033, 9050, 9066]) if (f.update(t).started) n++;
    expect(n).toBeLessThanOrEqual(2);
  });
});

describe('cornerRect', () => {
  it('places the patch in each corner', () => {
    expect(cornerRect('tl', 1920, 1080, 100)).toEqual({ x: 0, y: 0, w: 100, h: 100 });
    expect(cornerRect('tr', 1920, 1080, 100)).toEqual({ x: 1820, y: 0, w: 100, h: 100 });
    expect(cornerRect('bl', 1920, 1080, 100)).toEqual({ x: 0, y: 980, w: 100, h: 100 });
    expect(cornerRect('br', 1920, 1080, 100)).toEqual({ x: 1820, y: 980, w: 100, h: 100 });
    expect(cornerRect('br', 100, 50, 400)).toEqual({ x: 50, y: 0, w: 50, h: 50 });
  });
});

describe('latency-flash module (fake rAF clock)', () => {
  const P = 1000 / 60;
  function setup(params: Record<string, unknown> = {}) {
    const env = installTimingEnv({ params });
    const mod = createLatencyFlash();
    mod.mount(env.el, env.ctx);
    return { env, mod };
  }
  it('stays black until triggered, then logs the rAF timestamp of the first white frame', () => {
    const { env, mod } = setup();
    try {
      env.frames(10, P);
      expect(env.logsOf('flash')).toHaveLength(0);
      expect(mod.key!({ key: ' ' } as KeyboardEvent)).toBe(true);
      env.frame(P);
      const l = env.logsOf('flash');
      expect(l).toHaveLength(1);
      expect(l[0]).toEqual({ t: env.now, frame: 10 });
      const last = env.g.fills.at(-1)!;
      expect(last).toMatchObject({ style: '#ffffff', x: 0, y: 0, w: 1920, h: 1080 });
      env.frames(10, P);                         // 167 ms > 100 ms hold
      expect(env.g.fills.at(-1)).toMatchObject({ style: '#000000', w: 1920, h: 1080 });
      mod.unmount();
    } finally { env.restore(); }
  });
  it('shows the idle hint on the HUD only and keeps the pattern pure black', () => {
    const { env, mod } = setup();
    try {
      expect(env.huds[0]).toBe('Space / tap = flash \u00b7 \u2190/\u2192 = full-screen or corner \u00b7 max 2 Hz');
      env.frames(20, P);
      expect(env.g.texts).toHaveLength(0);
      expect(env.g.fills.every((f) => f.style === '#000000')).toBe(true);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('paints only on state changes', () => {
    const { env, mod } = setup();
    try {
      env.frames(5, P);
      const before = env.g.fills.length;
      env.frames(100, P);
      expect(env.g.fills.length).toBe(before);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('tap and Enter trigger, and a second trigger inside 500 ms is ignored', () => {
    const { env, mod } = setup();
    try {
      env.frames(3, P);
      expect(mod.gesture!('tap')).toBe(true);
      env.frame(P);
      expect(mod.key!({ key: 'Enter' } as KeyboardEvent)).toBe(true);
      env.frames(3, P);
      expect(env.logsOf('flash')).toHaveLength(1);
      env.frames(40, P);
      mod.key!({ key: ' ' } as KeyboardEvent);
      env.frame(P);
      expect(env.logsOf('flash')).toHaveLength(2);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('corner patch mode draws only a small white square', () => {
    const { env, mod } = setup({ mode: 'corner', corner: 'tl', patchPx: 100 });
    try {
      env.frames(2, P);
      mod.gesture!('tap');
      env.frame(P);
      const white = env.g.fills.filter((f) => f.style === '#ffffff');
      expect(white).toEqual([{ style: '#ffffff', x: 0, y: 0, w: 100, h: 100 }]);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('scheduled mode flashes on its own and clamps a too-fast interval', () => {
    const { env, mod } = setup({ schedule: true, intervalMs: 100 });
    try {
      env.frames(60 * 10, P);
      const l = env.logsOf('flash');
      expect(l.length).toBeGreaterThanOrEqual(1);
      expect(l.length).toBeLessThanOrEqual(20);
      for (let i = 1; i < l.length; i++) expect(l[i].t - l[i - 1].t).toBeGreaterThanOrEqual(499);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('swipes switch mode; other gestures are ignored', () => {
    const { env, mod } = setup();
    try {
      expect(mod.gesture!('swipe-left')).toBe(true);
      expect(mod.gesture!('swipe-right')).toBe(true);
      expect(mod.gesture!('swipe-up')).toBe(false);
      expect(mod.key!({ key: 'q' } as KeyboardEvent)).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });
});

describe('manifest', () => {
  it('requires the flash gate', () => {
    expect(manifest.id).toBe('latency-flash');
    expect(manifest.category).toBe('motion');
    expect(manifest.needs).toContain('flash');
    expect(manifest.needs).toContain('motion');
    expect(manifest.params.find((p) => p.key === 'rapid')!.default).toBe(false);
    expect(manifest.params.find((p) => p.key === 'schedule')!.default).toBe(false);
  });
});
