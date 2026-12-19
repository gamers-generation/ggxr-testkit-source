// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import {
  DELTAS, MAX_CHECK_SEC, autoBlock, ghostGone, initialState, nextPhase, pressStep, render, score, swatchLayout, tick,
} from './render';
import { pixelAt } from '../_shared/frame';
import { installFakeDom, SIZES } from '../_shared/testdom';
import manifest from './manifest.json';
import mod from './index';

const K = (key: string) => ({ key }) as KeyboardEvent;

describe('image-retention logic', () => {
  it('burn ends by time and by skip', () => {
    const s0 = initialState({ burnMin: '1' }, 1000);
    expect(s0.burnSecTarget).toBe(60);
    expect(tick(s0, 1000 + 59_900).s.phase).toBe('burn');
    const t = tick(s0, 1000 + 60_000);
    expect(t.s.phase).toBe('check');
    expect(t.s.burnSec).toBe(60);
    const sk = nextPhase(s0, 1000 + 12_340);
    expect(sk.s.phase).toBe('check');
    expect(sk.s.burnSec).toBe(12.3);
    expect(sk.s.phaseStartMs).toBe(13_340);
  });
  it('check records matches and ends on G or timeout', () => {
    let s = initialState({ startPhase: 'check', greyCode: 64 }, 0);
    expect(s.phase).toBe('check');
    s = pressStep(s, 2, 5000); s = pressStep(s, 6, 90_000);
    s = pressStep(s, 9, 91_000);
    expect(s.matches).toEqual([{ atSec: 5, step: 2, deltaCode: 2 }, { atSec: 90, step: 6, deltaCode: 8 }]);
    const g = ghostGone(s, 120_000);
    expect(g.emit).toBe(true);
    expect(g.s.ghostGoneSec).toBe(120);
    const to = tick(s, MAX_CHECK_SEC * 1000);
    expect(to.emit).toBe(true);
    expect(to.s.ghostGoneSec).toBeNull();
    expect(tick(s, 599_000).emit).toBe(false);
  });
  it('payload shape', () => {
    let s = initialState({ startPhase: 'check', greyCode: 128 }, 0);
    s = { ...s, burnSec: 120, blockPx: 135 };
    s = pressStep(s, 3, 4000);
    expect(score(ghostGone(s, 30_000).s)).toEqual({
      burnSec: 120, blockPx: 135, greyCode: 128, matches: [{ atSec: 4, step: 3, deltaCode: 3 }], ghostGoneSec: 30, method: 'observed',
    });
  });
  it('manifest documents method and keys', () => {
    expect(manifest.description).toContain('observed result');
    expect(manifest.description).toContain('not a light-meter measurement');
    expect(manifest.hotkeys['gesture:tap']).toBeTruthy();
    expect(manifest).not.toHaveProperty('needs');
    expect(DELTAS).toEqual([1, 2, 3, 4, 6, 8]);
  });
});

describe('image-retention pixels', () => {
  for (const [w, h] of SIZES) {
    it(`${w}x${h} burn checkerboard`, () => {
      const d = render(w, h, initialState({}, 0));
      const b = autoBlock(w, h);
      expect(b).toBe(Math.floor(h / 8));
      expect(pixelAt(d, w, 0, 0)).toEqual([255, 255, 255]);
      expect(pixelAt(d, w, b - 1, b - 1)).toEqual([255, 255, 255]);
      expect(pixelAt(d, w, b, 0)).toEqual([0, 0, 0]);
      expect(pixelAt(d, w, 0, b)).toEqual([0, 0, 0]);
      expect(pixelAt(d, w, b, b)).toEqual([255, 255, 255]);
    });
    for (const grey of [128, 64]) {
      it(`${w}x${h} check swatches exact at grey ${grey}`, () => {
        const d = render(w, h, initialState({ startPhase: 'check', greyCode: grey }, 0));
        expect(pixelAt(d, w, w >> 1, h >> 1)).toEqual([grey, grey, grey]);
        expect(pixelAt(d, w, w - 1, 0)).toEqual([grey, grey, grey]);
        swatchLayout(w, h).forEach((r, i) => {
          const l = grey + DELTAS[i];
          expect(pixelAt(d, w, r.x, r.y)).toEqual([l, l, l]);
          expect(pixelAt(d, w, r.x + r.cell - 1, r.y + r.cell - 1)).toEqual([l, l, l]);
          expect(pixelAt(d, w, r.x + r.cell, r.y)).toEqual([grey, grey, grey]);
          expect(pixelAt(d, w, r.x, r.y + r.cell)).toEqual([grey, grey, grey]);
          expect(pixelAt(d, w, r.x + r.cell, r.y + r.cell)).toEqual([l, l, l]);
          expect(r.x + r.size).toBeLessThan(w / 3);
        });
      });
    }
  }
  it('done phase is flat grey', () => {
    const s = { ...initialState({ startPhase: 'check' }, 0), phase: 'done' as const };
    const [w, h] = [1920, 1080];
    const r = swatchLayout(w, h)[5];
    expect(pixelAt(render(w, h, s), w, r.x, r.y)).toEqual([128, 128, 128]);
  });
});

describe('image-retention module', () => {
  it('keys, tap, score event', () => {
    let t = 0;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => t);
    const env = installFakeDom(1920, 1080, 1, { burnMin: '1' });
    const events: { e: string; d: any }[] = [];
    env.ctx.log = (e, d) => { events.push({ e, d }); };
    try {
      mod.mount(env.el, env.ctx);
      expect(env.huds.at(-1)).toContain('BURN');
      expect(env.huds.at(-1)).toContain('1:00');
      expect(mod.key!(K('3'))).toBe(false);
      t = 20_000;
      expect(mod.gesture!('tap')).toBe(true);
      expect(env.huds.at(-1)).toContain('CHECK');
      t = 25_000;
      mod.key!(K('2'));
      t = 40_000;
      mod.key!(K('G'));
      const sc = events.find((x) => x.e === 'score:retention');
      expect(sc?.d).toEqual({
        burnSec: 20, blockPx: 135, greyCode: 128, matches: [{ atSec: 5, step: 2, deltaCode: 2 }], ghostGoneSec: 20, method: 'observed',
      });
      mod.key!(K('r'));
      expect(env.huds.at(-1)).toContain('BURN');
      mod.unmount();
    } finally { spy.mockRestore(); env.restore(); }
  });
});
