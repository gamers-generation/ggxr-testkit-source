// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { FrameBuffer } from '../common';
import { centredBox, clampBox, moveBox, renderStray, resizeBox, COLORS } from './stray';
import manifest from './manifest.json';

const SIZES: [number, number][] = [[1920, 1080], [1920, 1200], [3840, 2160]];

describe('stray-light', () => {
  it('is a shape of Reflections with an inverse choice', () => {
    expect(manifest.params.find((p) => p.key === 'shape')!.options!.map((o) => o.value)).toContain('stray');
    expect(manifest.params.map((p) => p.key)).toEqual(expect.arrayContaining(['inverse', 'width', 'height']));
    for (const c of ['#ffffff', '#000000']) expect(manifest.description).toContain(c);
    expect(manifest).not.toHaveProperty('needs');
  });
  it('box maths clamps, centres and resizes about the centre', () => {
    expect(centredBox(200, 200, 1920, 1080)).toEqual({ x: 860, y: 440, w: 200, h: 200 });
    expect(clampBox({ x: -5, y: 5000, w: 200, h: 200 }, 1920, 1080)).toEqual({ x: 0, y: 880, w: 200, h: 200 });
    expect(clampBox({ x: 0, y: 0, w: 99999, h: 0 }, 1920, 1080)).toEqual({ x: 0, y: 0, w: 1920, h: 1 });
    expect(resizeBox({ x: 860, y: 440, w: 200, h: 200 }, 10, 10, 1920, 1080)).toEqual({ x: 855, y: 435, w: 210, h: 210 });
    expect(resizeBox({ x: 860, y: 440, w: 200, h: 200 }, 1, 1, 1920, 1080)).toEqual({ x: 860, y: 440, w: 201, h: 201 });
    expect(moveBox({ x: 860, y: 440, w: 200, h: 200 }, 1, -1, 1920, 1080)).toEqual({ x: 861, y: 439, w: 200, h: 200 });
  });
  for (const [W, H] of SIZES) {
    for (const v of ['white-on-black', 'black-on-white'] as const) {
      it(`${v} ${W}x${H}: exact box pixels`, () => {
        const box = centredBox(200, 120, W, H);
        const fb = new FrameBuffer(W, H);
        renderStray(fb, W, H, box, v);
        const { box: bc, bg } = COLORS[v];
        expect(fb.imageSmoothingEnabled).toBe(false);
        expect(fb.count(bc)).toBe(200 * 120);
        expect(fb.px(box.x, box.y)).toBe(bc);
        expect(fb.px(box.x + 199, box.y + 119)).toBe(bc);
        expect(fb.px(box.x - 1, box.y)).toBe(bg);
        expect(fb.px(box.x + 200, box.y)).toBe(bg);
        expect(fb.px(box.x, box.y + 120)).toBe(bg);
        expect(fb.px(0, 0)).toBe(bg);
        expect(fb.px(W - 1, H - 1)).toBe(bg);
      });
    }
  }
  it('1x1 box and full-screen box are exact', () => {
    const fb = new FrameBuffer(1920, 1080);
    renderStray(fb, 1920, 1080, { x: 959, y: 539, w: 1, h: 1 }, 'white-on-black');
    expect(fb.count('#ffffff')).toBe(1);
    renderStray(fb, 1920, 1080, { x: 0, y: 0, w: 1920, h: 1080 }, 'white-on-black');
    expect(fb.count('#ffffff')).toBe(1920 * 1080);
  });
});
