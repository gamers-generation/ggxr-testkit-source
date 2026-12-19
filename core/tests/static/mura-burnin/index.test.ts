// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { VIEWS, render } from './render';
import { pixelAt } from '../_shared/frame';
import { installFakeDom, SIZES } from '../_shared/testdom';
import manifest from './manifest.json';
import mod from './index';

const K = (key: string) => ({ key }) as KeyboardEvent;

describe('mura-burnin', () => {
  it('codes are documented exactly', () => {
    expect(VIEWS.map((v) => v.rgb.join(','))).toEqual([
      '16,16,16', '32,32,32', '64,64,64', '128,128,128', '32,0,0', '0,32,0', '0,0,32', '64,0,0', '0,64,0', '0,0,64',
    ]);
    for (const v of VIEWS) expect(manifest.description).toContain(`(${v.rgb.join(',')})`);
    expect(manifest).not.toHaveProperty('needs');
  });
  for (const [w, h] of SIZES) {
    it(`${w}x${h} fields are uniform`, () => {
      VIEWS.forEach((v, i) => {
        const d = render(w, h, { view: i });
        expect(d.length).toBe(w * h * 4);
        for (const [x, y] of [[0, 0], [w - 1, h - 1], [w >> 1, h >> 1], [w - 1, 0], [0, h - 1]]) {
          expect(pixelAt(d, w, x, y)).toEqual([...v.rgb]);
          expect(d[(y * w + x) * 4 + 3]).toBe(255);
        }
      });
    });
  }
  it('keys and gestures step', () => {
    const env = installFakeDom(1920, 1080, 1, { view: 0 });
    try {
      mod.mount(env.el, env.ctx);
      expect(env.huds.at(-1)).toContain('Grey 16');
      mod.gesture!('swipe-left');
      expect(env.huds.at(-1)).toContain('Grey 32');
      mod.gesture!('swipe-right'); mod.gesture!('swipe-right');
      expect(env.huds.at(-1)).toContain('Blue 64');
      mod.gesture!('tap');
      expect(env.huds.at(-1)).toContain('Grey 16');
      mod.key!(K('ArrowRight'));
      expect(env.huds.at(-1)).toContain('Grey 32');
      mod.key!(K('6'));
      expect(env.huds.at(-1)).toContain('Green 32');
      expect(mod.key!(K('x'))).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });
});
