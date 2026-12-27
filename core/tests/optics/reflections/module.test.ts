// SPDX-License-Identifier: GPL-3.0-only
// The mounted module: the stray-light box is a shape of Reflections and behaves as the old test did.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TestContext } from '../../../types';
import { FrameBuffer } from '../common';
import mod from './index';

const K = (key: string, extra: object = {}) => ({ key, ...extra }) as KeyboardEvent;

function mount(w: number, h: number, params: Record<string, unknown>) {
  const fb = new FrameBuffer(w, h);
  const huds: string[] = [];
  const canvas = { width: 0, height: 0, style: {}, getContext: () => fb, addEventListener: () => undefined, remove: () => undefined };
  vi.stubGlobal('document', { createElement: () => canvas });
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined, innerWidth: w, innerHeight: h, devicePixelRatio: 1 });
  const ctx: TestContext = {
    display: { width: w, height: h, dpr: 1, hz: 60, hdr: false, gamut: 'srgb' },
    params: { shape: 'box', size: 20, pos: 'centre', brightness: 255, inverse: false, width: 200, height: 200, ...params },
    media: () => '', mediaItems: () => [], hud: (t) => huds.push(t), log: () => undefined,
  };
  mod.mount({ appendChild: () => undefined } as unknown as HTMLElement, ctx);
  return { fb, huds, ctx };
}
afterEach(() => { mod.unmount(); vi.unstubAllGlobals(); });

describe('reflections with the stray-light box', () => {
  for (const [w, h] of [[1920, 1080], [3840, 2160]] as const) {
    it(`${w}x${h}: exact box, inverse, nudge and resize`, () => {
      const { fb, huds } = mount(w, h, { shape: 'stray' });
      const x = (w - 200) / 2, y = (h - 200) / 2;
      expect(fb.px(x, y)).toBe('#ffffff');
      expect(fb.px(x - 1, y)).toBe('#000000');
      expect(fb.px(x + 199, y + 199)).toBe('#ffffff');
      expect(fb.px(x + 200, y + 200)).toBe('#000000');
      expect(mod.gesture!('tap')).toBe(true);
      expect(fb.px(x, y)).toBe('#000000');
      expect(fb.px(0, 0)).toBe('#ffffff');
      mod.key!(K(' '));
      mod.key!(K('ArrowRight'));
      expect(huds.at(-1)).toContain(`at x=${x + 1} y=${y}`);
      mod.key!(K('+', { shiftKey: true }));
      expect(huds.at(-1)).toContain('box 210x210');
    });
  }
  it('the shape setting switches both ways; the inverse setting applies', () => {
    const { fb, ctx, huds } = mount(1920, 1080, { shape: 'stray', inverse: true });
    expect(fb.px(0, 0)).toBe('#ffffff');
    ctx.params.shape = 'box';
    mod.update!(ctx.params);
    expect(fb.px(0, 0)).toBe('#000000');
    expect(fb.px(960, 540)).toBe('#ffffff');
    mod.gesture!('swipe-right'); // shapes still step among themselves: box -> god rays, never into the stray box
    expect(huds.at(-1)).toContain('godrays');
    ctx.params.shape = 'stray';
    mod.update!(ctx.params);
    expect(huds.at(-1)).toContain('black-on-white  box 200x200');
  });
});
