// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  Fixer, SEQ, clampRate, clampRect, colorIndex, formatRemaining, HANDLE, HANDLE_VIS, type DrawRect,
} from './fixer';
import { Frame } from '../_shared/frame';
import { installFakeDom, SIZES } from '../_shared/testdom';
import manifest from './manifest.json';
import mod from './index';

const opts = { rate: 30, minutes: 10, size: 200, fullscreen: false };

function raster(W: number, H: number, rs: DrawRect[]): Frame {
  const f = new Frame(W, H);
  for (const r of rs) f.rect(r.x, r.y, r.w, r.h, r.rgb);
  return f;
}

describe('stuck-pixel-fixer manifest', () => {
  it('requires the flash gate and documents exact codes', () => {
    expect(manifest.needs).toEqual(['flash']);
    expect(manifest.category).toBe('pixel');
    for (const c of ['(255,0,0)', '(0,255,0)', '(0,0,255)', '(255,255,255)', '(0,0,0)']) expect(manifest.description).toContain(c);
    const rate = manifest.params.find((p) => p.key === 'rate')!;
    expect(rate).toMatchObject({ default: 30, max: 60 });
    expect(manifest.params.some((p) => p.key === 'minutes')).toBe(true);
  });
});

describe('rate and colour sequence', () => {
  it('caps the rate at 60 and defaults to 30', () => {
    expect(clampRate(500)).toBe(60);
    expect(clampRate(0)).toBe(30);
    expect(clampRate('abc')).toBe(30);
    expect(clampRate(-3)).toBe(30);
    expect(clampRate(0.2)).toBe(1);
    expect(clampRate(45)).toBe(45);
  });
  it('cycles R,G,B,W,K at the chosen rate', () => {
    expect(SEQ.map((s) => s.key).join('')).toBe('RGBWK');
    expect(colorIndex(0, 30)).toBe(0);
    expect(colorIndex(33, 30)).toBe(0);
    expect(colorIndex(34, 30)).toBe(1);
    expect(colorIndex(1000, 30)).toBe(0); // 30 changes = 6 full cycles
    expect(colorIndex(1000, 1)).toBe(1);
    expect(colorIndex(4000, 1)).toBe(4);
    expect(colorIndex(5000, 1)).toBe(0);
    expect(colorIndex(100, 60)).toBe(1); // 6 changes -> index 1
  });
});

describe('Fixer geometry (device pixels)', () => {
  for (const [W, H] of SIZES) {
    it(`${W}x${H} default patch is centred and black elsewhere`, () => {
      const f = new Fixer(W, H, opts);
      expect(f.rect).toEqual({ x: (W - 200) / 2, y: (H - 200) / 2, w: 200, h: 200 });
      const fr = raster(W, H, f.rects());
      expect(fr.get(0, 0)).toEqual([0, 0, 0]);
      expect(fr.get(W - 1, H - 1)).toEqual([0, 0, 0]);
      expect(fr.get(f.rect.x - 1, f.rect.y)).toEqual([0, 0, 0]);
      expect(fr.get(f.rect.x, f.rect.y)).toEqual([255, 0, 0]);
      expect(fr.get(f.rect.x + 199, f.rect.y + 199)).toEqual([255, 0, 0]);
      expect(fr.get(f.rect.x + 200, f.rect.y)).toEqual([0, 0, 0]);
      // handle outline: 1 px grey line beside the bottom-right corner
      const hx = f.rect.x + 200, hy = f.rect.y + 200;
      expect(fr.get(hx, hy)).toEqual([96, 96, 96]);
      expect(fr.get(hx + HANDLE_VIS - 1, hy + HANDLE_VIS - 1)).toEqual([96, 96, 96]);
      expect(fr.get(hx + 5, hy + 5)).toEqual([0, 0, 0]);
      // colours follow time
      const expected: [number, number, number][] = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [0, 0, 0]];
      expected.forEach((c, i) => {
        const g = new Fixer(W, H, { ...opts, rate: 1 });
        g.tick(i * 1000 + 1);
        expect(raster(W, H, g.rects()).get(g.rect.x + 10, g.rect.y + 10)).toEqual(c);
      });
    });
  }
  it('full-screen mode fills every pixel', () => {
    const f = new Fixer(1920, 1080, { ...opts, fullscreen: true });
    const fr = raster(1920, 1080, f.rects());
    expect(fr.get(0, 0)).toEqual([255, 0, 0]);
    expect(fr.get(1919, 1079)).toEqual([255, 0, 0]);
    f.toggleFullscreen();
    expect(raster(1920, 1080, f.rects()).get(0, 0)).toEqual([0, 0, 0]);
  });
  it('clamps rects to the screen', () => {
    expect(clampRect({ x: -50, y: 2000, w: 300, h: 300 }, 1920, 1080)).toEqual({ x: 0, y: 780, w: 300, h: 300 });
    expect(clampRect({ x: 0, y: 0, w: 99999, h: 1 }, 1920, 1080)).toEqual({ x: 0, y: 0, w: 1920, h: 4 });
  });
  it('arrow nudge moves 1 / 10 px and stays in bounds', () => {
    const f = new Fixer(1920, 1080, opts);
    const x0 = f.rect.x;
    f.nudge(1, 0); expect(f.rect.x).toBe(x0 + 1);
    f.nudge(-10, 0); expect(f.rect.x).toBe(x0 - 9);
    f.nudge(-99999, -99999); expect(f.rect).toMatchObject({ x: 0, y: 0 });
    f.nudge(99999, 99999); expect(f.rect).toMatchObject({ x: 1720, y: 880 });
  });
  it('drag moves, outside click jumps, handle resizes', () => {
    const f = new Fixer(1920, 1080, opts);
    const { x, y } = f.rect;
    f.pointerDown(x + 50, y + 60);
    f.pointerMove(x + 150, y + 160);
    f.pointerUp();
    expect(f.rect).toMatchObject({ x: x + 100, y: y + 100, w: 200, h: 200 });
    f.pointerMove(5, 5); // no drag active
    expect(f.rect.x).toBe(x + 100);
    // jump
    f.pointerDown(300, 300); f.pointerUp();
    expect(f.rect).toMatchObject({ x: 200, y: 200 });
    // resize via the corner handle
    const cx = f.rect.x + f.rect.w, cy = f.rect.y + f.rect.h;
    expect(f.onHandle(cx, cy)).toBe(true);
    expect(f.onHandle(cx + HANDLE / 2, cy)).toBe(false);
    f.pointerDown(cx + 3, cy + 3);
    f.pointerMove(700, 600);
    f.pointerUp();
    expect(f.rect).toEqual({ x: 200, y: 200, w: 500, h: 400 });
    f.resizeBy(10);
    expect(f.rect).toEqual({ x: 195, y: 195, w: 510, h: 410 });
  });
  it('timer stops the cycling and leaves black', () => {
    const f = new Fixer(1920, 1080, { ...opts, minutes: 1, rate: 1 });
    f.tick(59000);
    expect(f.finished).toBe(false);
    expect(formatRemaining(f.remainingMs)).toBe('0:01');
    f.tick(1000);
    expect(f.finished).toBe(true);
    const fr = raster(1920, 1080, f.rects());
    expect(fr.get(f.rect.x + 5, f.rect.y + 5)).toEqual([0, 0, 0]);
    expect(f.hud()).toContain('finished');
    f.tick(5000);
    expect(f.elapsedMs).toBe(60000);
    f.restart();
    expect(f.finished).toBe(false);
  });
  it('pause freezes time; minutes 0 means no timer', () => {
    const f = new Fixer(1920, 1080, { ...opts, minutes: 0 });
    f.togglePause();
    f.tick(1000);
    expect(f.elapsedMs).toBe(0);
    f.togglePause();
    f.tick(10 * 3600 * 1000);
    expect(f.finished).toBe(false);
    expect(f.hud()).toContain('no timer');
  });
});

describe('module wiring', () => {
  it('mounts, handles keys, gestures and pointer events', () => {
    const env = installFakeDom(1920, 1080, 1, { rate: 30, minutes: 10, patchSize: 200, fullscreen: false });
    try {
      mod.mount(env.el, env.ctx);
      const cv = env.canvases[0];
      expect(cv.width).toBe(1920);
      expect(cv.height).toBe(1080);
      const first = cv.fills.filter((f) => f.style === '#ff0000');
      expect(first[0]).toMatchObject({ x: 860, y: 440, w: 200, h: 200 });
      expect(env.huds.at(-1)).toContain('30 Hz');
      expect(mod.key!({ key: 'ArrowRight' } as KeyboardEvent)).toBe(true);
      expect(env.huds.at(-1)).toContain('at 861,440');
      expect(mod.key!({ key: 'ArrowDown', shiftKey: true } as KeyboardEvent)).toBe(true);
      expect(env.huds.at(-1)).toContain('at 861,450');
      expect(mod.key!({ key: 'f' } as KeyboardEvent)).toBe(true);
      expect(env.huds.at(-1)).toContain('full screen 1920x1080');
      expect(mod.gesture!('long-press')).toBe(true);
      expect(env.huds.at(-1)).toContain('patch');
      expect(mod.gesture!('swipe-up')).toBe(true);
      expect(env.huds.at(-1)).toContain('patch 240x240');
      expect(mod.gesture!('tap')).toBe(false);
      expect(mod.key!({ key: 'q' } as KeyboardEvent)).toBe(false);
      // pointer drag
      const x = 861 - 20, y = 450 - 20;
      cv.listeners.pointerdown[0]({ clientX: x + 100, clientY: y + 100, pointerId: 1 });
      cv.listeners.pointermove[0]({ clientX: x + 110, clientY: y + 130, pointerId: 1 });
      cv.listeners.pointerup[0]({});
      expect(env.huds.at(-1)).toContain(`at ${x + 10},${y + 30}`);
      mod.update!({ rate: 500, minutes: 5 });
      expect(env.huds.at(-1)).toContain('60 Hz');
      mod.unmount();
      expect(cv.removed).toBe(true);
    } finally { env.restore(); }
  });
});
