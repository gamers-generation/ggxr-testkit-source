// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { GAMMAS, checkerValue, columns, gammaCode, lineValue, rows, render } from './render';
import { pixelAt } from '../_shared/frame';
import { installFakeDom, SIZES } from '../_shared/testdom';
import manifest from './manifest.json';
import mod from './index';

const K = (key: string) => ({ key }) as KeyboardEvent;
const g = (c: number) => [c, c, c];

describe('gamma-check', () => {
  it('codes are exact and documented', () => {
    expect(GAMMAS.map(gammaCode)).toEqual([174, 180, 186, 191, 195]);
    for (const c of [174, 180, 186, 191, 195]) expect(manifest.description).toContain(`(${c},${c},${c})`);
    expect(manifest).not.toHaveProperty('needs');
    expect(manifest.params[0].default).toBe('all');
  });
  for (const [w, h] of SIZES) {
    it(`${w}x${h} all-gamma layout, lines and checker at 1 px`, () => {
      const d = render(w, h, { view: 0 });
      expect(d.length).toBe(w * h * 4);
      const cols = columns(w);
      expect(cols[4][1]).toBe(w);
      for (const r of rows(h, 0)) {
        const code = gammaCode(r.gamma);
        const mid = Math.floor((r.y0 + r.y1) / 2);
        for (const c of [0, 2, 4]) {
          const [x0, x1] = cols[c];
          // sample below the label text region (bottom of row)
          expect(pixelAt(d, w, x0, r.y1 - 1)).toEqual(g(code));
          expect(pixelAt(d, w, x1 - 1, r.y0)).toEqual(g(code));
          expect(pixelAt(d, w, Math.floor((x0 + x1) / 2), mid)).toEqual(g(code));
        }
        // lines: alternate every device row, every column
        const [lx0, lx1] = cols[1];
        for (let y = r.y0; y < Math.min(r.y1, r.y0 + 6); y++) {
          for (const x of [lx0, lx0 + 1, lx1 - 1]) expect(pixelAt(d, w, x, y)).toEqual(g(lineValue(x, y)));
        }
        expect(pixelAt(d, w, lx0 + 3, 2)).toEqual(g(255));
        expect(pixelAt(d, w, lx0 + 3, 3)).toEqual(g(0));
        // checker
        const [cx0, cx1] = cols[3];
        for (let y = r.y0; y < r.y0 + 4; y++) {
          for (const x of [cx0, cx0 + 1, cx0 + 2, cx1 - 1]) expect(pixelAt(d, w, x, y)).toEqual(g(checkerValue(x, y)));
        }
        expect(pixelAt(d, w, cx0, 0)).not.toEqual(pixelAt(d, w, cx0 + 1, 0));
        expect(pixelAt(d, w, cx0, 0)).not.toEqual(pixelAt(d, w, cx0, 1));
        // 50% average of the fine patterns
        let sum = 0;
        for (let x = lx0; x < lx0 + 100; x++) for (let y = r.y0; y < r.y0 + 100; y++) sum += pixelAt(d, w, x, y)[0];
        expect(sum / 10000).toBeCloseTo(127.5, 5);
      }
      // label margin has label pixels (grey 160)
      let lab = 0;
      for (let y = 0; y < h / 5; y++) for (let x = 0; x < cols[0][0]; x++) if (d[(y * w + x) * 4] === 160) lab++;
      expect(lab).toBeGreaterThan(100);
    });
    it(`${w}x${h} single-gamma view`, () => {
      GAMMAS.forEach((gm, i) => {
        const d = render(w, h, { view: i + 1 });
        const [x0] = columns(w)[0];
        expect(pixelAt(d, w, x0, 0)).toEqual(g(gammaCode(gm)));
        expect(pixelAt(d, w, x0 + 5, h - 1)).toEqual(g(gammaCode(gm)));
      });
    });
  }
  it('keys and gestures step views', () => {
    const env = installFakeDom(1920, 1080, 1, { view: 'all' });
    try {
      mod.mount(env.el, env.ctx);
      expect(env.huds.at(-1)).toContain('All gammas');
      mod.gesture!('swipe-left');
      expect(env.huds.at(-1)).toContain('Gamma 1.8');
      mod.gesture!('tap');
      expect(env.huds.at(-1)).toContain('Gamma 2.0');
      mod.gesture!('swipe-right'); mod.gesture!('swipe-right');
      expect(env.huds.at(-1)).toContain('All gammas');
      mod.gesture!('swipe-right');
      expect(env.huds.at(-1)).toContain('Gamma 2.6');
      mod.key!(K('3'));
      expect(env.huds.at(-1)).toContain('Gamma 2.2: solid code 186');
      mod.key!(K('0'));
      expect(env.huds.at(-1)).toContain('All gammas');
      mod.unmount();
    } finally { env.restore(); }
  });
});
