// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { parseShotArg } from './shot';
import { parseQaArg } from './qa';

const arg = (o: unknown): string[] => [`--ggxr-shot=${JSON.stringify(o)}`];

describe('shot options', () => {
  it('parses the P4 capture options', () => {
    const o = parseShotArg(arg({
      test: 'pursuit', width: 1280, height: 720, out: 'x.png',
      overlay: { text: 'VITURE Beast', corner: 'br', showClock: false },
      slate: { countdownSec: 2, label: 'A' }, slateAt: 2.5, screen: 'shootout', plUser: true, quickStep: 3, prompt: { id: 'a' }, fovDist: 381.9,
    }))!;
    expect(o.overlay).toEqual({ text: 'VITURE Beast', corner: 'br', showClock: false });
    expect(o.slate).toEqual({ flash: true, beep: false, countdownSec: 2, label: 'A' });
    expect(o.slateAt).toBe(2.5);
    expect(o.screen).toBe('shootout');
    expect(o.plUser).toBe(true);
    expect(o.quickStep).toBe(3);
    expect(o.fovDist).toBe(381.9);
  });
  it('falls back for bad values and leaves options out when absent', () => {
    const o = parseShotArg(arg({ test: 't', width: 10, height: 10, out: 'x.png', overlay: { text: 'a', corner: 'zz' } }))!;
    expect(o.overlay!.corner).toBe('tl');
    expect(o.slate).toBeUndefined();
    expect(o.slateAt).toBeUndefined();
    expect(o.quickStep).toBeUndefined();
    expect(parseShotArg([])).toBeNull();
  });
});

describe('qa options', () => {
  it('clamps and defaults', () => {
    const q = parseQaArg([`--ggxr-qa=${JSON.stringify({ stepSec: 9999, countdownSec: -3, out: 'a.json' })}`])!;
    expect(q.mode).toBe('playlist');
    expect(q.stepSec).toBe(120);
    expect(q.countdownSec).toBe(0);
    expect(q.width).toBe(1280);
    expect(parseQaArg([`--ggxr-qa=${JSON.stringify({ mode: 'quick' })}`])!.mode).toBe('quick');
    expect(parseQaArg([])).toBeNull();
  });
});
