// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  LOUPE_CELLS, LOUPE_BORDER, RING_RADIUS, ZOOMS, copyOrShow, exportJson, loadMarks, loupePlacement, loupeSize,
  marksSummary, onRing, pixelOf, renderField, renderLoupe, ringColor, saveMarks, storageKey, toggleMark,
} from './hunt';
import { pixelAt, type RGB3 } from '../_shared/frame';
import { installFakeDom, SIZES } from '../_shared/testdom';
import manifest from './manifest.json';
import mod from './index';
import { PRESETS, parseHex, presetIndexForColor, presetIndexForKey, stepIndex, toHex } from './colors';

const K = (key: string, extra: object = {}) => ({ key, ...extra }) as KeyboardEvent;
const WHITE: RGB3 = [255, 255, 255];

describe('dead-pixel-hunt manifest and helpers', () => {
  it('documents codes and is not flashing', () => {
    for (const c of ['(255,0,0)', '(0,255,0)', '(0,0,255)', '(0,255,255)', '(255,0,255)', '(255,255,0)', '(255,255,255)', '(0,0,0)']) {
      expect(manifest.description).toContain(c);
    }
    expect(manifest).not.toHaveProperty('needs');
    expect(manifest.category).toBe('pixel');
    expect(ZOOMS).toEqual([4, 8, 16]);
  });
  it('storage key uses product code and resolution', () => {
    expect(storageKey('VIT0120', 1920, 1080)).toBe('ggxr.deadpixels.VIT0120.1920x1080');
    expect(storageKey(undefined, 3840, 2160)).toBe('ggxr.deadpixels.unknown.3840x2160');
  });
  it('marks round-trip through storage and toggle', () => {
    const m = new Map<string, string>();
    const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
    expect(loadMarks(st, 'k')).toEqual([]);
    let marks = toggleMark([], { x: 5, y: 6 });
    marks = toggleMark(marks, { x: 7, y: 8 });
    saveMarks(st, 'k', marks);
    expect(loadMarks(st, 'k')).toEqual([{ x: 5, y: 6 }, { x: 7, y: 8 }]);
    expect(toggleMark(marks, { x: 5, y: 6 })).toEqual([{ x: 7, y: 8 }]);
    m.set('bad', '{nope');
    expect(loadMarks(st, 'bad')).toEqual([]);
    expect(marksSummary([])).toBe('marks: none');
    expect(marksSummary(marks)).toBe('marks 2: (5,6) (7,8)');
  });
  it('export falls back to HUD text when the clipboard is unavailable', async () => {
    const json = exportJson('VIT0120', 1920, 1080, [{ x: 1, y: 2 }]);
    expect(JSON.parse(json)).toEqual({ product: 'VIT0120', resolution: { width: 1920, height: 1080 }, marks: [{ x: 1, y: 2 }] });
    const got: string[] = [];
    expect(await copyOrShow(json, 1, { writeText: async (t) => { got.push(t); } })).toBe('Copied 1 mark to clipboard');
    expect(got[0]).toBe(json);
    expect(await copyOrShow(json, 1, { writeText: async () => { throw new Error('denied'); } })).toContain('"product": "VIT0120"');
    expect(await copyOrShow(json, 1, undefined)).toContain('Clipboard unavailable');
  });
});

describe('ring and loupe pixels', () => {
  it('ring is 1 px wide at radius 8 and leaves the centre clear', () => {
    const m = { x: 100, y: 100 };
    expect(onRing(m, 100, 100)).toBe(false);
    expect(onRing(m, 108, 100)).toBe(true);
    expect(onRing(m, 92, 100)).toBe(true);
    expect(onRing(m, 100, 108)).toBe(true);
    expect(onRing(m, 109, 100)).toBe(false);
    expect(onRing(m, 107, 100)).toBe(false);
    expect(ringColor(WHITE)).toEqual([0, 0, 0]);
    expect(ringColor([0, 0, 0])).toEqual([255, 255, 255]);
    expect(RING_RADIUS).toBe(8);
  });
  for (const [w, h] of SIZES) {
    it(`${w}x${h} field, marks and loupe`, () => {
      const marks = [{ x: 10, y: 20 }, { x: w - 1, y: h - 1 }];
      const d = renderField(w, h, WHITE, marks);
      expect(d.length).toBe(w * h * 4);
      expect(pixelAt(d, w, 0, 0)).toEqual([255, 255, 255]);
      expect(pixelAt(d, w, 10, 20)).toEqual([255, 255, 255]);
      expect(pixelAt(d, w, 18, 20)).toEqual([0, 0, 0]);
      expect(pixelAt(d, w, 2, 20)).toEqual([0, 0, 0]);
      expect(pixelAt(d, w, 10, 12)).toEqual([0, 0, 0]);
      expect(pixelAt(d, w, w - 1, h - 1 - 8)).toEqual([0, 0, 0]);
      expect(pixelAt(d, w, w >> 1, h >> 1)).toEqual([255, 255, 255]);
      // field matches the pure per-pixel function
      for (const [x, y] of [[18, 20], [19, 20], [10, 28], [w - 9, h - 1], [500, 500]]) {
        expect(pixelAt(d, w, x, y)).toEqual([...pixelOf(WHITE, marks, x, y)]);
      }
      // loupe at every zoom: exact integer blocks, nearest neighbour
      for (const z of ZOOMS) {
        const rgb: RGB3 = [255, 0, 0];
        const bad = { x: 300, y: 300 };
        const sample = (x: number, y: number): RGB3 | null =>
          x < 0 || y < 0 || x >= w || y >= h ? null : x === bad.x && y === bad.y ? [0, 255, 0] : rgb;
        const lp = renderLoupe(sample, 300, 300, z);
        const size = loupeSize(z);
        expect(lp.size).toBe(size);
        expect(lp.data.length).toBe(size * size * 4);
        expect(size).toBe(LOUPE_CELLS[z] * z + 2 * LOUPE_BORDER);
        const half = (LOUPE_CELLS[z] - 1) / 2;
        const o = LOUPE_BORDER + half * z;
        // centre cell: all z*z pixels green
        for (const [ox, oy] of [[0, 0], [z - 1, 0], [0, z - 1], [z - 1, z - 1], [z >> 1, z >> 1]]) {
          expect(pixelAt(lp.data, size, o + ox, o + oy)).toEqual([0, 255, 0]);
        }
        // neighbours are red blocks, exact edges
        expect(pixelAt(lp.data, size, o - 2, o)).toEqual([255, 0, 0]);
        expect(pixelAt(lp.data, size, o + z + 1, o + z - 1)).toEqual([255, 0, 0]);
        expect(pixelAt(lp.data, size, LOUPE_BORDER, LOUPE_BORDER)).toEqual([255, 0, 0]);
        // border: outer black, inner white
        expect(pixelAt(lp.data, size, 0, 0)).toEqual([0, 0, 0]);
        expect(pixelAt(lp.data, size, 1, 1)).toEqual([255, 255, 255]);
        // outline of centre cell is the inverse of green
        expect(pixelAt(lp.data, size, o - 1, o)).toEqual([255, 0, 255]);
        // off-screen sampling
        const edge = renderLoupe(sample, 0, 0, z);
        expect(pixelAt(edge.data, size, LOUPE_BORDER, LOUPE_BORDER)).toEqual([32, 32, 32]);
      }
      const p = loupePlacement(w, h, { x: w - 5, y: h - 5 }, 100);
      expect(p.x + 100).toBeLessThanOrEqual(w);
      expect(p.y + 100).toBeLessThanOrEqual(h);
      expect(loupePlacement(w, h, { x: 0, y: 0 }, 100)).toEqual({ x: 24, y: 24 });
    });
  }
});

describe('module wiring', () => {
  it('colours step, marks persist per product and resolution, export works', async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const ident = { productCode: 'VIT0120' };
    const env = installFakeDom(1920, 1080, 1, { color: '#ffffff', zoom: '8', loupe: true }, ident);
    try {
      mod.mount(env.el, env.ctx);
      expect(env.canvases.length).toBe(2);
      expect(env.canvases[0].width).toBe(1920);
      expect(env.huds.at(-1)).toContain('W #ffffff  8x');
      mod.gesture!('swipe-left');
      expect(env.huds.at(-1)).toContain('K #000000');
      mod.gesture!('swipe-right');
      mod.key!(K('3'));
      expect(env.huds.at(-1)).toContain('B #0000ff');
      mod.key!(K(' '));
      expect(env.huds.at(-1)).toContain('C #00ffff');
      mod.gesture!('swipe-up');
      expect(env.huds.at(-1)).toContain('16x');
      mod.gesture!('swipe-down'); mod.gesture!('swipe-down');
      expect(env.huds.at(-1)).toContain('4x');
      // mark with no pointer yet
      mod.key!(K('m'));
      expect(env.huds.at(-1)).toContain('move the pointer');
      // pointer move shows device pixel coordinates
      const cv = env.canvases[0];
      await sleep(60);
      cv.listeners.pointermove[0]({ clientX: 400.7, clientY: 300.2 });
      expect(env.huds.at(-1)).toContain('pixel 400,300');
      mod.key!(K('ArrowRight', { shiftKey: true }));
      expect(env.huds.at(-1)).toContain('pixel 401,300');
      mod.key!(K('m'));
      expect(env.huds.at(-1)).toContain('marks 1: (401,300)');
      cv.listeners.pointerdown[0]({ clientX: 10, clientY: 10, pointerType: 'mouse', button: 0 });
      expect(env.huds.at(-1)).toContain('marks 2: (401,300) (10,10)');
      expect(env.store.get('ggxr.deadpixels.VIT0120.1920x1080')).toBe('[{"x":401,"y":300},{"x":10,"y":10}]');
      // the base canvas was redrawn with the ring
      const last = env.canvases[0].puts.at(-1)!;
      expect(pixelAt(last.data, 1920, 409, 300)).not.toEqual(pixelAt(last.data, 1920, 1000, 700));
      // touch long-press marks at the last pointer position
      cv.listeners.pointerdown[0]({ clientX: 50, clientY: 60, pointerType: 'touch' });
      expect(env.huds.at(-1)).toContain('marks 2');
      mod.gesture!('long-press');
      expect(env.huds.at(-1)).toContain('(50,60)');
      mod.key!(K('Backspace'));
      expect(env.huds.at(-1)).toContain('marks 2');
      mod.key!(K('C'));
      expect(env.huds.at(-1)).toContain('marks: none');
      expect(env.store.get('ggxr.deadpixels.VIT0120.1920x1080')).toBe('[]');
      mod.key!(K('E'));
      await Promise.resolve(); await Promise.resolve();
      expect(env.huds.at(-1)).toMatch(/Clipboard unavailable|Copied/);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('uses "unknown" when no product code and reloads saved marks', () => {
    const env = installFakeDom(1920, 1080, 1, { color: '#ff0000', loupe: true });
    try {
      env.store.set('ggxr.deadpixels.unknown.1920x1080', '[{"x":3,"y":4}]');
      mod.mount(env.el, env.ctx);
      expect(env.huds.at(-1)).toContain('marks 1: (3,4)');
      expect(env.huds.at(-1)).toContain('R #ff0000');
      mod.unmount();
    } finally { env.restore(); }
  });
});

describe('solid colour (loupe off)', () => {
  it('manifest: any colour, loupe off by default', () => {
    expect(manifest.params[0]).toMatchObject({ key: 'color', type: 'color', default: '#ffffff' });
    expect(manifest.params[1]).toMatchObject({ key: 'loupe', type: 'boolean', default: false });
    for (const p of PRESETS) expect(manifest.description).toContain(p.hex);
  });
  for (const [w, h] of [[1920, 1080], [3840, 2160]] as const) {
    it(`${w}x${h}: every pixel is the exact code, saved marks are not drawn`, () => {
      for (const [hex, rgb] of [...PRESETS.map((p) => [p.hex, parseHex(p.hex)!] as const), ['#123456', { r: 0x12, g: 0x34, b: 0x56 }] as const]) {
        const env = installFakeDom(w, h, 1, { color: hex, loupe: false });
        try {
          env.store.set(`ggxr.deadpixels.unknown.${w}x${h}`, '[{"x":30,"y":40}]');
          mod.mount(env.el, env.ctx);
          const put = env.canvases[0].puts.at(-1)!;
          const want = new Uint32Array(new Uint8Array([rgb.r, rgb.g, rgb.b, 255]).buffer)[0];
          expect(put.w).toBe(w);
          expect(new Uint32Array(put.data.buffer).every((v) => v === want), hex).toBe(true);
          mod.unmount();
        } finally { env.restore(); }
      }
    });
  }
  it('keys and gestures step the colours; swipe up and down turn the loupe on and off', () => {
    const env = installFakeDom(1920, 1080, 1, { color: '#ff0000', zoom: '4' });
    try {
      mod.mount(env.el, env.ctx);
      expect(env.huds.at(-1)).toContain('#ff0000');
      expect(env.huds.at(-1)).toContain('loupe off');
      expect(mod.gesture!('long-press')).toBe(false);
      expect(mod.gesture!('swipe-down')).toBe(false);
      expect(mod.key!(K('m'))).toBe(false);
      mod.gesture!('swipe-left');
      expect(env.huds.at(-1)).toContain('#00ff00');
      mod.gesture!('swipe-right'); mod.gesture!('swipe-right');
      expect(env.huds.at(-1)).toContain('#000000');
      expect(mod.gesture!('swipe-up')).toBe(true);
      expect(env.ctx.params.loupe).toBe(true);
      expect(env.huds.at(-1)).toContain('4x');
      expect(mod.gesture!('swipe-down')).toBe(true);
      expect(env.huds.at(-1)).toContain('loupe off');
      mod.unmount();
    } finally { env.restore(); }
  });
  it('steps from a custom colour to the first or last preset', () => {
    expect([stepIndex(-1, 1), stepIndex(-1, -1), stepIndex(7, 1), stepIndex(0, -1)]).toEqual([0, 7, 0, 7]);
  });
});

describe('parseHex and presets', () => {
  it('parses #rrggbb and #rgb, rejects the rest, round-trips', () => {
    expect(parseHex('#ff8000')).toEqual({ r: 255, g: 128, b: 0 });
    expect(parseHex('#f0a')).toEqual({ r: 255, g: 0, b: 170 });
    for (const s of ['', 'ff0000', '#ff00', '#gg0000', 'red', undefined, 42]) expect(parseHex(s)).toBeNull();
    for (const p of PRESETS) expect(toHex(parseHex(p.hex)!)).toBe(p.hex);
  });
  it('are the documented codes in order, keys 1-8', () => {
    expect(PRESETS.map((p) => [p.key, p.hex])).toEqual([
      ['R', '#ff0000'], ['G', '#00ff00'], ['B', '#0000ff'], ['C', '#00ffff'],
      ['M', '#ff00ff'], ['Y', '#ffff00'], ['W', '#ffffff'], ['K', '#000000'],
    ]);
    expect([presetIndexForKey('1'), presetIndexForKey('8'), presetIndexForKey('9')]).toEqual([0, 7, -1]);
    expect(presetIndexForColor({ r: 254, g: 255, b: 0 })).toBe(-1);
  });
});
