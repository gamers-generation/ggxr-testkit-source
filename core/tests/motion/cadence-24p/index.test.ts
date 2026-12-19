// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  RunTracker, cadencePattern, contentIndex, observedText, panOffset, parseFps, stepPx, tileStripes,
} from './cadence';
import { createCadence } from './index';
import { installTimingEnv } from '../_timing/testenv';
import manifest from './manifest.json';

describe('cadencePattern', () => {
  it('60 Hz, 24 fps = 3:2', () => expect(cadencePattern(60, 24).text).toBe('3:2'));
  it('120 Hz, 24 fps = 5:5', () => expect(cadencePattern(120, 24).text).toBe('5:5'));
  it('144 Hz, 24 fps = 6:6', () => expect(cadencePattern(144, 24).text).toBe('6:6'));
  it('240 Hz, 24 fps = 10:10', () => expect(cadencePattern(240, 24).text).toBe('10:10'));
  it('50 Hz, 25 fps = 2:2', () => expect(cadencePattern(50, 25).text).toBe('2:2'));
  it('48 Hz and 30 fps', () => {
    expect(cadencePattern(48, 24).text).toBe('2:2');
    expect(cadencePattern(60, 30).text).toBe('2:2');
  });
  it('60 Hz, 25 fps = 3:2:3:2:2', () => expect(cadencePattern(60, 25).text).toBe('3:2:3:2:2'));
  it('NTSC rates: 59.94 / 23.976 = 3:2 and 119.88 / 23.976 = 5:5', () => {
    expect(cadencePattern(59.94, 24000 / 1001).text).toBe('3:2');
    expect(cadencePattern(119.88, 24000 / 1001).text).toBe('5:5');
  });
  it('tolerates measurement noise', () => {
    expect(cadencePattern(59.97, 24).text).toBe('3:2');
    expect(cadencePattern(119.95, 24).text).toBe('5:5');
    expect(cadencePattern(143.9, 24).text).toBe('6:6');
  });
  it('75 Hz, 24 fps has a long cycle summing to 25 refreshes', () => {
    const p = cadencePattern(75, 24);
    expect(p.counts.reduce((a, b) => a + b, 0)).toBe(25);
    expect(p.counts).toHaveLength(8);
  });
  it('counts always sum to the refreshes in the cycle', () => {
    for (const [hz, fps] of [[60, 24], [60, 25], [90, 24], [100, 24], [165, 24], [72, 24]] as const) {
      const p = cadencePattern(hz, fps);
      expect(p.exact).toBe(true);
      const total = p.counts.reduce((a, b) => a + b, 0);
      expect(total / p.counts.length).toBeCloseTo(hz / fps, 1);
    }
  });
  it('flags an irregular ratio and handles bad input', () => {
    expect(cadencePattern(57, 25).exact).toBe(false);
    expect(cadencePattern(0, 24).text).toBe('--');
    expect(cadencePattern(60, 0).text).toBe('--');
  });
  it('cannot show a frame for less than one refresh', () => {
    expect(cadencePattern(24, 60).exact).toBe(false);
  });
});

describe('content stepping', () => {
  it('parseFps', () => {
    expect(parseFps('24')).toBe(24);
    expect(parseFps('23.976')).toBeCloseTo(24000 / 1001, 9);
    expect(parseFps('25')).toBe(25);
    expect(parseFps('junk')).toBe(24);
    expect(parseFps(1000)).toBe(120);
  });
  it('contentIndex steps 24 times per second', () => {
    expect(contentIndex(1000, 1000, 24, 16.667)).toBe(0);
    expect(contentIndex(2000, 1000, 24, 16.667)).toBe(24);
    expect(contentIndex(3000, 1000, 24, 8.333)).toBe(48);
  });
  it('stepPx is a whole number of device pixels, at least 1', () => {
    expect(stepPx(480, 24, 1)).toBe(20);
    expect(stepPx(480, 24, 2)).toBe(40);
    expect(stepPx(480, 23.976, 1)).toBe(20);
    expect(stepPx(1, 24, 1)).toBe(1);
    expect(Number.isInteger(stepPx(500, 24, 1.25))).toBe(true);
  });
  it('panOffset wraps to the tile', () => {
    expect(panOffset(0, 20, 512)).toBe(0);
    expect(panOffset(26, 20, 512)).toBe(8);
    expect(panOffset(5, 20, 0)).toBe(0);
  });
  it('tileStripes fill the tile, start white and end black', () => {
    for (const dpr of [1, 1.5, 2]) {
      const tw = Math.round(512 * dpr);
      const s = tileStripes(tw, dpr);
      expect(s.length % 2).toBe(0);
      expect(s[0]).toBe(0);
      for (let i = 0; i < s.length; i += 2) {
        expect(s[i + 1]).toBeGreaterThan(s[i]);
        if (i > 0) expect(s[i]).toBeGreaterThan(s[i - 1]);
      }
      expect(s[s.length - 1]).toBeLessThan(tw);
    }
  });
});

describe('observed cadence from timestamps', () => {
  function simulate(hz: number, fps: number, frames: number, jitterMs = 0) {
    const period = 1000 / hz;
    const tr = new RunTracker();
    const t0 = 5000;
    for (let i = 0; i < frames; i++) {
      const t = t0 + i * period + Math.sin(i * 2.3) * jitterMs;
      tr.feed(contentIndex(t, t0, fps, period));
    }
    return tr;
  }
  it('60 Hz shows 3 and 2 alternating', () => {
    const r = simulate(60, 24, 240).recent(8);
    expect(r).toHaveLength(8);
    expect(r.every((v) => v === 2 || v === 3)).toBe(true);
    expect(r.slice(0, 7).every((v, i) => v !== r[i + 1])).toBe(true);
    expect(observedText(r)).toMatch(/^([23]:){7}[23]$/);
  });
  it('120 Hz shows 5:5 even with 0.3 ms timestamp jitter', () => {
    expect(simulate(120, 24, 600, 0.3).recent(10)).toEqual(new Array(10).fill(5));
  });
  it('144 Hz shows 6s, 50 Hz at 25 fps shows 2s', () => {
    expect(simulate(144, 24, 600, 0.2).recent(8)).toEqual(new Array(8).fill(6));
    expect(simulate(50, 25, 300, 0.2).recent(8)).toEqual(new Array(8).fill(2));
  });
  it('observed runs match the expected pattern at 60 Hz / 25 fps', () => {
    const r = simulate(60, 25, 600).recent(10);
    const exp = cadencePattern(60, 25).counts;
    const joined = exp.concat(exp, exp).join(',');
    expect(joined).toContain(r.slice(0, 5).join(','));
  });
  it('a dropped refresh makes a run longer, not a new pattern', () => {
    const tr = new RunTracker();
    tr.feed(0); tr.feed(0); tr.feed(1); tr.feed(1); tr.feed(1); tr.feed(1); tr.feed(2);
    // The first run (joined mid-frame) is dropped; the 4-refresh run is kept as 4, not folded into a pattern.
    expect(tr.recent(5)).toEqual([4]);
  });
  it('reset empties the history', () => {
    const tr = simulate(60, 24, 100);
    tr.reset();
    expect(tr.length).toBe(0);
    expect(observedText(tr.recent(5))).toBe('--');
  });
});

describe('cadence-24p module (fake rAF clock)', () => {
  const P60 = 1000 / 60;
  function setup(params: Record<string, unknown>, hz = 60) {
    const env = installTimingEnv({ hz, params });
    const mod = createCadence();
    mod.mount(env.el, env.ctx);
    return { env, mod };
  }
  it('logs the expected cadence for the measured Hz', () => {
    const { env, mod } = setup({ fps: '24', speed: 480 });
    try {
      env.frames(300, P60);
      const l = env.logsOf('cadence');
      expect(l.length).toBeGreaterThanOrEqual(1);
      expect(l[0]).toMatchObject({ pattern: '3:2', fps: 24 });
      expect(l[0].hz).toBeCloseTo(60, 1);
      const obs = env.g.texts.map((t) => t.s).filter((s) => s.startsWith('Observed on screen')).at(-1)!;
      expect(obs).toMatch(/Observed on screen: [23](:[23])+/);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('shows 5:5 on a 120 Hz timeline', () => {
    const { env, mod } = setup({ fps: '24' }, 120);
    try {
      env.frames(400, 1000 / 120);
      expect(env.logsOf('cadence')[0].pattern).toBe('5:5');
      const obs = env.g.texts.map((t) => t.s).filter((s) => s.startsWith('Observed on screen')).at(-1)!;
      expect(obs).toContain('5:5:5:5');
      mod.unmount();
    } finally { env.restore(); }
  });
  it('repaints the pattern only on 24 fps content boundaries', () => {
    const { env, mod } = setup({ fps: '24' });
    try {
      env.frames(5, P60);
      env.g.fills.length = 0;
      env.frames(120, P60);            // 2 seconds
      const repaints = env.g.fills.filter((f) => f.style === '#000000' && f.w === 1920 && f.h === 864);
      expect(repaints.length).toBeGreaterThanOrEqual(47);
      expect(repaints.length).toBeLessThanOrEqual(49);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('steps through the rates with keys and swipes and logs cadence', () => {
    const { env, mod } = setup({ fps: '24' });
    try {
      env.frames(10, P60);
      expect(mod.gesture!('swipe-left')).toBe(true);
      expect(env.logsOf('cadence').at(-1).fps).toBe(25);
      expect(mod.gesture!('swipe-left')).toBe(true);
      expect(env.logsOf('cadence').at(-1).fps).toBeCloseTo(24000 / 1001, 6);
      expect(mod.key!({ key: 'ArrowLeft' } as KeyboardEvent)).toBe(true);
      expect(env.logsOf('cadence').at(-1).fps).toBe(25);
      expect(mod.gesture!('tap')).toBe(true);
      expect(mod.gesture!('swipe-down')).toBe(false);
      mod.update!({ fps: '24', speed: 960 });
      expect(env.logsOf('cadence').at(-1).fps).toBe(24);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('does not resize the canvas or measure text while running', () => {
    const { env, mod } = setup({ fps: '24' });
    try {
      env.frames(200, P60);
      expect(env.canvas.widthSets).toBe(1);
      expect(env.g.measureCalls).toBe(0);
      mod.unmount();
    } finally { env.restore(); }
  });
});

describe('manifest', () => {
  it('is a motion test with fps and speed params', () => {
    expect(manifest.id).toBe('cadence-24p');
    expect(manifest.category).toBe('motion');
    expect(manifest.needs).toContain('motion');
    expect(manifest.needs).toContain('flash');
    expect((manifest.params.find((p) => p.key === 'fps') as any).options.map((o: { value: string }) => o.value)).toEqual(['23.976', '24', '25']);
    expect(manifest.params.some((p) => p.key === 'speed')).toBe(true);
  });
});
