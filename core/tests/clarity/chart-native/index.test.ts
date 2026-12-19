// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { chartGeometry, layoutNative, GREY_CODES, COLOR_CODES, CONTRAST_CODES, hex } from './layout';
import { makeBuf, rasterRects, px, SIZES } from '../_shared/testbuf';
import { lineRects, ringRects } from '../_shared/ops';
import manifest from './manifest.json';

const EXTRA: [number, number][] = [...SIZES, [3840, 1080]];

describe('native chart pixel-exact', () => {
  for (const dark of [false, true]) {
    for (const [w, h] of EXTRA) {
      describe(`${w}x${h} ${dark ? 'dark' : 'light'}`, () => {
        const G = chartGeometry(w, h, dark);
        const { ops } = layoutNative(w, h, dark);
        const b = rasterRects(makeBuf(w, h, '#ff00aa'), ops);
        const mid = (r: { x: number; y: number; w: number; h: number }) => px(b, r.x + (r.w >> 1), r.y + (r.h >> 1));

        it('border stripes start at pixel 0,0 with fg and alternate every stripe length', () => {
          expect(px(b, 0, 0)).toBe(G.fg);
          expect(px(b, G.stripeL - 1, 0)).toBe(G.fg);
          expect(px(b, G.stripeL, 0)).toBe(G.bg);
          expect(px(b, 0, G.stripeT - 1)).toBe(G.fg);
          expect(px(b, G.stripeL, G.stripeT - 1)).toBe(G.bg);
          expect(px(b, 0, h - 1)).toBe(G.fg);
          expect(px(b, 0, G.stripeT)).toBe(G.fg); // left border starts below the top stripe
          expect(px(b, 0, G.stripeT + G.stripeL)).toBe(G.bg);
        });

        it('every pixel is an exact code (nothing unpainted, no antialiased greys on exact elements)', () => {
          const allowed = new Set<string>([G.fg, G.bg, '#000000', '#ffffff', '#808080', '#ff0000', '#00ff00', '#0000ff', '#00ffff', '#ff00ff', '#ffff00',
            ...GREY_CODES.map(hex), ...CONTRAST_CODES.map(hex), ...[224, 192, 160, 96].map(hex)]);
          const seen = new Set<string>();
          for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) seen.add(px(b, x, y));
          for (const c of seen) expect(allowed.has(c), c).toBe(true);
        });

        it('keystone grid lines are exactly 1 device pixel wide and fg', () => {
          const g = G.grid;
          const lx = g.x + Math.round((50 * G.s)); // first inner vertical line
          const y = g.y + 3; // above the diagonals' crossings, between horizontals
          expect(px(b, lx, y)).toBe(G.fg);
          expect(px(b, lx - 1, y)).toBe(G.bg);
          expect(px(b, lx + 1, y)).toBe(G.bg);
          const ly = g.y + Math.round(50 * G.s);
          const x = g.x + 7;
          expect(px(b, x, ly)).toBe(G.fg);
          expect(px(b, x, ly - 1)).toBe(G.bg);
          expect(px(b, x, ly + 1)).toBe(G.bg);
          expect(px(b, g.x, Math.floor(g.y + 40 * G.s))).toBe(G.fg); // frame left edge, 1 px
          expect(px(b, g.x - 1, Math.floor(g.y + 40 * G.s))).toBe(G.bg);
          expect(px(b, g.x, g.y)).toBe('#ff0000'); // diagonal starts on the frame corner (drawn last)
        });

        it('grey patches carry the exact SVG codes', () => {
          GREY_CODES.forEach((v, i) => expect(mid(G.greyPatches[i])).toBe(hex(v)));
        });

        it('colour patches carry the exact SVG codes', () => {
          COLOR_CODES.forEach((c, i) => expect(mid(G.colorPatches[i])).toBe(c));
        });

        it('contrast bars 128..173 step 5', () => {
          CONTRAST_CODES.forEach((v, i) => expect(mid(G.contrastBars[i])).toBe(hex(v)));
        });

        it('corner boxes: 128 grey, 1 px fg outline, white disc, anchored to screen corners', () => {
          for (const bx of G.cornerBoxes) {
            expect(px(b, bx.x, bx.y)).toBe(G.fg);
            expect(px(b, bx.x + 1, bx.y + 1)).toBe('#808080');
            expect(px(b, bx.x + (bx.w >> 1), bx.y + (bx.h >> 1))).toBe('#ffffff');
          }
          expect(G.cornerBoxes[0].x).toBe(Math.max(1, Math.round(50 * G.s)));
          expect(G.cornerBoxes[1].x + G.cornerBoxes[1].w).toBe(w - Math.max(1, Math.round(50 * G.s)));
        });

        it('centre cross is symmetric around the exact screen centre', () => {
          const cx = w / 2, cy = h / 2;
          expect(px(b, cx - 1, cy - 1)).toBe(G.fg);
          expect(px(b, cx, cy)).toBe(G.fg);
          expect(px(b, cx - 1, cy)).toBe(G.fg);
          expect(px(b, cx, cy - 1)).toBe(G.fg);
          const arm = Math.max(1, Math.round(20 * G.s));
          expect(px(b, cx - 1, cy - arm - 1 + 0)).toBe(G.fg);
          expect(px(b, cx, cy + arm)).toBe(G.fg);
          expect(px(b, cx - 2, cy - 1 - arm - 2)).not.toBe(G.fg);
          expect(G.cross.v.x + G.cross.v.w).toBe(w - G.cross.v.x); // mirror symmetry
          expect(G.cross.h.y + G.cross.h.h).toBe(h - G.cross.h.y);
          expect(G.cross.v.w).toBe(2);
        });

        it('USAF-style bar groups are exact: 1 px bars with 1 px gaps', () => {
          const ux = G.ox + Math.round(1100 * G.s), uy = G.oy + Math.round(484 * G.s);
          expect([0, 1, 2, 3, 4].map((i) => px(b, ux + 2, uy + i))).toEqual([G.fg, G.bg, G.fg, G.bg, G.fg]);
          expect(px(b, ux + 2, uy + 5)).toBe(G.bg);
        });

        it('logo is the real PNG at 150 design units; text sizes are unscaled device px', () => {
          const logo = ops.find((o) => o.k === 'image');
          expect(logo).toMatchObject({ id: 'badge', w: Math.round(150 * G.s), h: Math.round(150 * G.s) });
          const sizes = ops.filter((o) => o.k === 'text').map((o) => (o as { size: number }).size);
          expect(sizes).toEqual(expect.arrayContaining([36, 24, 12, 10, 8]));
          expect(ops.filter((o) => o.k === 'star')).toHaveLength(1);
        });
      });
    }
  }

  it('scale is 1 at 1920x1080/1920x1200/3840x1080 and 2 at 3840x2160', () => {
    expect(chartGeometry(1920, 1080, false).s).toBe(1);
    expect(chartGeometry(1920, 1200, false)).toMatchObject({ s: 1, ox: 0, oy: 60 });
    expect(chartGeometry(3840, 1080, false)).toMatchObject({ s: 1, ox: 960, oy: 0 });
    expect(chartGeometry(3840, 2160, false)).toMatchObject({ s: 2, ox: 0, oy: 0 });
  });

  it('1920x1080 matches the SVG layout 1:1 (grey patch 0 at x=305,y=800 130x110)', () => {
    const G = chartGeometry(1920, 1080, false);
    expect(G.greyPatches[0]).toEqual({ x: 305, y: 800, w: 130, h: 110 });
    expect(G.greyPatches[10]).toEqual({ x: 1605, y: 800, w: 130, h: 110 });
    expect(G.colorPatches[6]).toEqual({ x: 1355, y: 925, w: 180, h: 110 });
    expect(G.grid).toEqual({ x: 350, y: 50, w: 400, h: 300 });
    expect(G.star).toEqual({ cx: 960, cy: 340, r: 150 });
    expect(G.cross.v).toEqual({ x: 959, y: 519, w: 2, h: 42 });
  });
});

describe('shape helpers', () => {
  it('lineRects draws exactly one pixel per major step', () => {
    for (const [x1, y1] of [[100, 0], [0, 100], [100, 100], [100, 37], [37, 100], [-60, 80]]) {
      const b = rasterRects(makeBuf(220, 220, '#000000'), lineRects(110, 10, 110 + x1, 10 + y1, '#ffffff'));
      let n = 0;
      for (let y = 0; y < 220; y++) for (let x = 0; x < 220; x++) if (px(b, x, y) === '#ffffff') n++;
      expect(n).toBe(Math.max(Math.abs(x1), Math.abs(y1)) + 1);
    }
  });
  it('ring is symmetric about a half-pixel centre', () => {
    const b = rasterRects(makeBuf(64, 64, '#000000'), ringRects(32, 32, 11, 9, '#ffffff'));
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) expect(px(b, x, y)).toBe(px(b, 63 - x, y));
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) expect(px(b, x, y)).toBe(px(b, x, 63 - y));
  });
});

describe('manifest', () => {
  it('documents exact codes and has no flash need', () => {
    expect(manifest.id).toBe('chart-native');
    for (const s of ['(255,0,0)', '(128,128,128)', '255,230,204,179,153,128,102,77,51,26,0', '#ffffff', '#000000', 'gg_badge.png']) {
      expect(manifest.description).toContain(s);
    }
    expect(manifest).not.toHaveProperty('needs');
  });
});
