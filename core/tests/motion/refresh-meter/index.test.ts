// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  IntervalRing, barClass, barFraction, formatReadout, VIEWS,
} from './meter';
import { createRefreshMeter } from './index';
import { installTimingEnv } from '../_timing/testenv';
import manifest from './manifest.json';

const HZ120 = 1000 / 120;

describe('IntervalRing', () => {
  it('keeps the newest values in order', () => {
    const r = new IntervalRing(3);
    [1, 2, 3, 4, 5].forEach((v) => r.push(v));
    expect(r.length).toBe(3);
    expect([r.at(0), r.at(1), r.at(2)]).toEqual([3, 4, 5]);
    r.clear();
    expect(r.length).toBe(0);
  });
});

describe('graph scaling', () => {
  it('midline is the period, top is 2x', () => {
    expect(barFraction(8, 8)).toBeCloseTo(0.5);
    expect(barFraction(100, 8)).toBe(1);
    expect(barFraction(5, 0)).toBe(0);
  });
  it('classifies bars', () => {
    expect(barClass(8.3, 8.33)).toBe(0);
    expect(barClass(11, 8.33)).toBe(1);
    expect(barClass(25, 8.33)).toBe(2);
  });
});

describe('formatReadout', () => {
  it('formats 2 decimals, difference and no warning at 0.1%', () => {
    const r = formatReadout({ hz: 119.88, periodMs: 8.3417, jitterMs: 0.05, samples: 600, missed: 0, reportedHz: 120, edidHz: 119.88 });
    expect(r.hz).toBe('119.88');
    expect(r.diff).toBe('-0.10 %');
    expect(r.edid).toBe('119.88 Hz');
    expect(r.warning).toBe('');
  });
  it('warns above 1% and handles unknown values', () => {
    const r = formatReadout({ hz: 60, periodMs: 16.667, jitterMs: 0.1, samples: 10, missed: 2, reportedHz: 120, edidHz: null });
    expect(r.warning).toContain('WARNING');
    expect(r.edid).toBe('n/a');
    const u = formatReadout({ hz: 0, periodMs: 0, jitterMs: 0, samples: 0, missed: 0, reportedHz: 0, edidHz: null });
    expect(u.hz).toBe('---.--');
    expect(u.diff).toBe('n/a');
    expect(u.reported).toBe('unknown');
  });
});

describe('refresh-meter module (fake rAF clock)', () => {
  function setup(opts: Parameters<typeof installTimingEnv>[0] = { hz: 120 }) {
    const env = installTimingEnv(opts);
    const mod = createRefreshMeter();
    mod.mount(env.el, env.ctx);
    return { env, mod };
  }

  it('logs hz once per second with the full payload', () => {
    const { env, mod } = setup({ hz: 120, identity: { nativeMode: { width: 1920, height: 1080, hz: 119.88 } } });
    try {
      env.frames(400, HZ120);
      const logs = env.logsOf('hz');
      expect(logs.length).toBeGreaterThanOrEqual(2);
      const l = logs.at(-1);
      expect(Object.keys(l).sort()).toEqual(['edidHz', 'hz', 'jitterMs', 'missed', 'periodMs', 'reportedHz', 'samples'].sort());
      expect(l.hz).toBeCloseTo(120, 1);
      expect(l.periodMs).toBeCloseTo(HZ120, 3);
      expect(l.reportedHz).toBe(120);
      expect(l.edidHz).toBe(119.88);
      expect(l.missed).toBe(0);
      expect(env.logsOf('missed')).toHaveLength(0);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('logs missed events and counts them', () => {
    const { env, mod } = setup();
    try {
      env.frames(150, HZ120);
      env.frame(HZ120 * 3);          // frame 150 (after the 1 s warm-up): two skipped vsyncs
      env.frames(200, HZ120);
      const m = env.logsOf('missed');
      expect(m).toHaveLength(1);
      expect(m[0].frame).toBe(150);
      expect(m[0].skipped).toBe(2);
      expect(m[0].dt).toBeCloseTo(HZ120 * 3, 6);
      expect(env.logsOf('hz').at(-1).missed).toBe(2);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('does not log misses that happen inside the 30-frame warm-up', () => {
    const { env, mod } = setup();
    try {
      env.frames(10, HZ120);
      env.frame(200);
      env.frames(100, HZ120);
      expect(env.logsOf('missed')).toHaveLength(0);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('ignores a startup hitch at frames 39-42 (time-based 1 s warm-up) and shows warming up', () => {
    const { env, mod } = setup();
    try {
      env.frames(39, HZ120);
      env.seq([25, 33, 30, 8]);
      env.frames(40, HZ120);
      expect(env.g.texts.some((t) => t.s === 'warming up...')).toBe(true);
      env.frames(250, HZ120);
      expect(env.logsOf('missed')).toHaveLength(0);
      expect(env.logsOf('hz').at(-1).missed).toBe(0);
      expect(env.logsOf('hz').at(-1).hz).toBeCloseTo(120, 1);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('R and tap reset the counters', () => {
    const { env, mod } = setup();
    try {
      env.frames(200, HZ120);
      env.frame(HZ120 * 4);
      env.frames(100, HZ120);
      expect(env.logsOf('hz').at(-1).missed).toBe(3);
      expect(mod.key!({ key: 'r' } as KeyboardEvent)).toBe(true);
      env.frames(300, HZ120);
      expect(env.logsOf('hz').at(-1).missed).toBe(0);
      env.frame(HZ120 * 3);
      expect(mod.gesture!('tap')).toBe(true);
      env.frames(300, HZ120);
      expect(env.logsOf('hz').at(-1).missed).toBe(0);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('handles keys and gestures', () => {
    const { env, mod } = setup();
    try {
      env.frames(5, HZ120);
      expect(mod.key!({ key: 'q' } as KeyboardEvent)).toBe(false);
      expect(mod.key!({ key: 'r', ctrlKey: true } as KeyboardEvent)).toBe(false);
      expect(mod.gesture!('swipe-left')).toBe(true);
      expect(mod.gesture!('swipe-right')).toBe(true);
      expect(mod.gesture!('swipe-up')).toBe(false);
      expect(VIEWS).toEqual(['live', 'cumulative']);
      mod.unmount();
    } finally { env.restore(); }
  });

  it('keeps a static layout: no canvas resize and no text measurement while running', () => {
    const { env, mod } = setup({ hz: 120, dpr: 2, width: 1280, height: 720 });
    try {
      expect(env.canvas.width).toBe(2560);
      expect(env.canvas.height).toBe(1440);
      env.frames(300, HZ120);
      expect(env.canvas.widthSets).toBe(1);
      expect(env.canvas.heightSets).toBe(1);
      expect(env.g.measureCalls).toBe(0);
      mod.unmount();
      expect(env.canvas.removed).toBe(true);
      expect(env.pending()).toBe(false);
    } finally { env.restore(); }
  });

  it('shows the big readout with 2 decimals and a warning when far from reported', () => {
    const { env, mod } = setup({ hz: 144 });
    try {
      env.frames(250, HZ120);
      const texts = env.g.texts.map((t) => t.s);
      expect(texts).toContain('120.00');
      expect(texts.some((s) => s.startsWith('WARNING'))).toBe(true);
      mod.unmount();
    } finally { env.restore(); }
  });
});

describe('text fits at 1920x1080, 1920x1200 and 3840x2160', () => {
  for (const [w, h] of [[1920, 1080], [1920, 1200], [3840, 2160]] as const) {
    it(`budgets every string inside the canvas at ${w}x${h}`, () => {
      const env = installTimingEnv({ hz: 144, width: w, height: h });
      const mod = createRefreshMeter();
      try {
        mod.mount(env.el, env.ctx);
        env.frames(300, HZ120);
        for (const t of env.g.texts) {
          const px = Number(/(\d+)px/.exec(t.font)![1]);
          const wd = t.s.length * px * 0.62;
          const right = t.align === 'right' ? t.x : t.x + wd;
          const left = t.align === 'right' ? t.x - wd : t.x;
          expect(right, t.s).toBeLessThanOrEqual(w);
          expect(left, t.s).toBeGreaterThanOrEqual(0);
        }
        mod.unmount();
      } finally { env.restore(); }
    });
  }
});

describe('manifest', () => {
  it('is a motion test', () => {
    expect(manifest.id).toBe('refresh-meter');
    expect(manifest.category).toBe('motion');
    expect(manifest.needs).toContain('motion');
    expect(manifest.needs).not.toContain('flash');
    expect(Object.keys(manifest.hotkeys)).toContain('gesture:tap');
  });
});
