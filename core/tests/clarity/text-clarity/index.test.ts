// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { layoutText, FONT_SIZES, VIEW_NAMES, tokenize, columnBoxes, fitText, MAX_ADVANCE, LIGHT, DARK, wrap, cellValue } from './layout';
import { makeBuf, rasterRects, px, SIZES } from '../_shared/testbuf';
import { stepView, gestureDelta, keyDelta } from '../_shared/host';
import mod from './index';
import manifest from './manifest.json';

type T = { k: 'text'; size: number; font: string; weight?: string; x: number; y: number; text: string };

describe('text-clarity layout', () => {
  for (const [w, h] of SIZES) {
    describe(`${w}x${h}`, () => {
      it('specimen has sizes 8..24 in sans, serif and mono, light and dark', () => {
        for (const view of [0, 1]) {
          const { ops } = layoutText(w, h, view, false);
          const texts = ops.filter((o) => o.k === 'text') as T[];
          const sizes = new Set(texts.map((t) => t.size));
          for (const s of FONT_SIZES) expect(sizes.has(s)).toBe(true);
          expect(Math.min(...FONT_SIZES)).toBe(8);
          expect(Math.max(...FONT_SIZES)).toBe(24);
          const fonts = new Set(texts.map((t) => t.font));
          expect([...fonts].some((f) => f.includes('Arial'))).toBe(true);
          expect([...fonts].some((f) => f.includes('Georgia'))).toBe(true);
          expect([...fonts].some((f) => f.includes('Consolas'))).toBe(true);
          const b = rasterRects(makeBuf(w, h, '#ff00ff'), ops);
          expect(px(b, 0, 0)).toBe(view === 0 ? '#ffffff' : '#000000');
          expect(px(b, w - 1, h - 1)).toBe(view === 0 ? '#ffffff' : '#000000');
        }
      });
      it('text stays inside the surface (specimen)', () => {
        const { ops } = layoutText(w, h, 0, false);
        for (const t of ops.filter((o) => o.k === 'text') as T[]) {
          expect(t.x).toBeGreaterThanOrEqual(0); expect(t.x).toBeLessThan(w);
          expect(t.y).toBeGreaterThan(0); expect(t.y).toBeLessThanOrEqual(h);
        }
      });
      it('column boxes do not overlap, stay on screen, and every specimen line fits its column', () => {
        const bx = columnBoxes(w);
        bx.forEach((c, i) => {
          expect(c.x).toBeGreaterThanOrEqual(0); expect(c.x + c.w).toBeLessThanOrEqual(w);
          if (i) expect(c.x).toBeGreaterThan(bx[i - 1].x + bx[i - 1].w);
        });
        const { ops } = layoutText(w, h, 0, false);
        for (const t of ops.filter((o) => o.k === 'text') as T[]) {
          const col = bx.find((c) => t.x === c.x);
          if (!col || t.y === 28) continue; // heading labels
          expect(t.text.length * t.size * MAX_ADVANCE).toBeLessThanOrEqual(col.w);
        }
      });
      it('mock views fill the screen and use exact rule pixels', () => {
        for (const dark of [false, true]) {
          const P = dark ? DARK : LIGHT;
          for (const view of [2, 3, 4]) {
            const { ops } = layoutText(w, h, view, dark);
            const b = rasterRects(makeBuf(w, h, '#ff00ff'), ops);
            expect(px(b, w - 1, h - 1) === '#ff00ff').toBe(false);
            if (view === 2) {
              expect(px(b, 56, 200)).toBe(P.line); // gutter divider exactly 1 px
              expect(px(b, 55, 200)).toBe(P.panel);
              expect(px(b, w - 1, 100)).toBe(P.bg);
            }
            if (view === 3) {
              expect(px(b, 44 + 110 - 1, 100)).toBe(P.line); // column rule
              expect(px(b, 44 + 110 - 2, 100) === P.line).toBe(false);
              expect(ops.some((o) => o.k === 'text')).toBe(true);
            }
            if (view === 4) expect(px(b, 10, 10)).toBe(P.accent);
          }
        }
      });
    });
  }
  it('tokenizer colours comments, strings, numbers and keywords', () => {
    const t = tokenize('const x = "a"; // hi 42', LIGHT);
    const col = (s: string) => t.find((r) => r[0] === s)?.[1];
    expect(col('const')).toBe(LIGHT.kw);
    expect(col('"a"')).toBe(LIGHT.str);
    expect(col('// hi 42')).toBe(LIGHT.com);
    expect(tokenize('n = 42', DARK).find((r) => r[0] === '42')?.[1]).toBe(DARK.num);
    expect(tokenize('a b', LIGHT).map((r) => r[0]).join('')).toBe('a b');
  });
  it('fitText truncates only when needed', () => {
    expect(fitText('abc', 24, 500)).toBe('abc');
    expect(fitText('x'.repeat(100), 24, 592).length).toBe(Math.floor(592 / (24 * MAX_ADVANCE)));
  });
  it('wrap and cellValue are deterministic', () => {
    expect(wrap('aa bb cc dd', 5)).toEqual(['aa bb', 'cc dd']);
    expect(cellValue(3, 4)).toEqual(cellValue(3, 4));
    expect(cellValue(0, 0).t).toBe('Model');
  });
});

describe('text-clarity stepping', () => {
  it('maps keys and gestures to view deltas with wrap-around', () => {
    expect(keyDelta({ key: 'ArrowRight', ctrlKey: false, metaKey: false, altKey: false })).toBe(1);
    expect(keyDelta({ key: ' ', ctrlKey: false, metaKey: false, altKey: false })).toBe(1);
    expect(keyDelta({ key: 'ArrowLeft', ctrlKey: false, metaKey: false, altKey: false })).toBe(-1);
    expect(keyDelta({ key: 'ArrowLeft', ctrlKey: true, metaKey: false, altKey: false })).toBe(0);
    expect(gestureDelta('swipe-left')).toBe(1);
    expect(gestureDelta('tap')).toBe(1);
    expect(gestureDelta('swipe-right')).toBe(-1);
    expect(gestureDelta('long-press')).toBe(0);
    expect(stepView(4, 1, 5)).toBe(0);
    expect(stepView(0, -1, 5)).toBe(4);
  });
  it('module exposes key and gesture handlers', () => {
    expect(typeof mod.key).toBe('function');
    expect(typeof mod.gesture).toBe('function');
    expect(VIEW_NAMES).toHaveLength(5);
  });
  it('manifest documents codes', () => {
    expect(manifest.id).toBe('text-clarity');
    expect(manifest.description).toContain('#595959');
    expect(manifest.description).toContain('grayscale');
    expect(manifest).not.toHaveProperty('needs');
  });
});
