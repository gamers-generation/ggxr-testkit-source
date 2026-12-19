// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { FrameBuffer } from '../common';
import { BAR_CODES, clampLevel, labelText, layout, renderDimming } from './geometry';
import manifest from './manifest.json';
import mod from './index';

const SIZES: [number, number][] = [[1920, 1080], [1920, 1200], [3840, 2160]];

describe('dimming-steps', () => {
  it('bar codes and manifest agree', () => {
    expect(BAR_CODES).toEqual([0, 26, 51, 77, 102, 128, 153, 179, 204, 230, 255]);
    expect(manifest.params.find((p) => p.key === 'steps')!.default).toBe(9);
    for (const c of ['#1a1a1a', '#e6e6e6', '#ffffff', '#000000']) expect(manifest.description).toContain(c);
    expect(manifest).not.toHaveProperty('needs');
  });
  it('label and clamping', () => {
    expect(labelText(3, 9)).toBe('Dimming level 3 / 9');
    expect(clampLevel(-4, 9)).toBe(0);
    expect(clampLevel(40, 9)).toBe(9);
  });
  it('gesture handler exists and handles swipes', () => {
    expect(mod.gesture?.('swipe-up')).toBe(false);
  });
  for (const [W, H] of SIZES) {
    it(`${W}x${H}: bars, patch, ticks pixel-exact`, () => {
      const N = 9, level = 4;
      const fb = new FrameBuffer(W, H);
      renderDimming(fb, W, H, level, N);
      const L = layout(W, H, N);
      expect(fb.imageSmoothingEnabled).toBe(false);
      // bars tile the 80% band without gaps, each uniformly its code
      let xEnd = L.bars[0].rect.x;
      L.bars.forEach((b, i) => {
        expect(b.rect.x).toBe(xEnd);
        xEnd = b.rect.x + b.rect.w;
        const hex = '#' + BAR_CODES[i].toString(16).padStart(2, '0').repeat(3);
        expect(fb.px(b.rect.x, b.rect.y)).toBe(hex);
        expect(fb.px(b.rect.x + b.rect.w - 1, b.rect.y + b.rect.h - 1)).toBe(hex);
        expect(fb.px(b.rect.x + (b.rect.w >> 1), b.rect.y - 1)).toBe('#000000');
        expect(fb.px(b.rect.x + (b.rect.w >> 1), b.rect.y + b.rect.h)).toBe('#000000');
      });
      expect(xEnd).toBe(W - Math.round(W * 0.1));
      expect(fb.px(L.bars[0].rect.x - 1, L.bars[0].rect.y)).toBe('#000000');
      // patch
      expect(fb.count('#ffffff', L.patch)).toBe(L.patch.w * L.patch.h);
      expect(fb.px(L.patch.x - 1, L.patch.y)).toBe('#000000');
      // ticks: only the current one is white
      L.ticks.forEach((t, i) => expect(fb.px(t.x, t.y)).toBe(i === level ? '#ffffff' : '#333333'));
      expect(L.ticks).toHaveLength(N + 1);
      // text recorded
      expect(fb.texts.map((t) => t.text)).toContain('Dimming level 4 / 9');
    });
  }
  it('1920x1080 key geometry', () => {
    const L = layout(1920, 1080, 9);
    expect(L.bars[0].rect).toEqual({ x: 192, y: 324, w: 139, h: 270 });
    expect(L.patch).toEqual({ x: 192, y: 670, w: 384, h: 216 });
  });
});
