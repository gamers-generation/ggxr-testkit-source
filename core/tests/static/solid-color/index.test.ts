// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  PRESETS, parseHex, toHex, nextIndex, prevIndex, presetIndexForKey, presetIndexForColor,
} from './colors';
import { paint, type PaintTarget } from './index';
import manifest from './manifest.json';

describe('parseHex', () => {
  it('parses #rrggbb case-insensitively', () => {
    expect(parseHex('#ff8000')).toEqual({ r: 255, g: 128, b: 0 });
    expect(parseHex('#AbCdEf')).toEqual({ r: 0xab, g: 0xcd, b: 0xef });
  });
  it('expands short form', () => {
    expect(parseHex('#f0a')).toEqual({ r: 255, g: 0, b: 170 });
    expect(parseHex('#FFF')).toEqual({ r: 255, g: 255, b: 255 });
  });
  it('rejects invalid input', () => {
    for (const s of ['', 'ff0000', '#ff00', '#ff00000', '#gg0000', '#12345g', 'red']) {
      expect(parseHex(s)).toBeNull();
    }
    expect(parseHex(undefined)).toBeNull();
    expect(parseHex(42)).toBeNull();
  });
  it('round-trips with toHex', () => {
    expect(toHex({ r: 1, g: 2, b: 255 })).toBe('#0102ff');
    for (const p of PRESETS) expect(toHex(parseHex(p.hex)!)).toBe(p.hex);
  });
});

describe('presets', () => {
  it('match the documented exact codes in order', () => {
    expect(PRESETS.map((p) => [p.key, p.hex])).toEqual([
      ['R', '#ff0000'], ['G', '#00ff00'], ['B', '#0000ff'], ['C', '#00ffff'],
      ['M', '#ff00ff'], ['Y', '#ffff00'], ['W', '#ffffff'], ['K', '#000000'],
    ]);
  });
  it('are documented in the manifest', () => {
    expect(manifest.id).toBe('solid-color');
    expect(manifest.params[0].default).toBe('#ff0000');
    for (const p of PRESETS) expect(manifest.description).toContain(p.hex);
    expect(manifest).not.toHaveProperty('needs');
  });
  it('maps keys 1-8 and wraps cycling', () => {
    expect(presetIndexForKey('1')).toBe(0);
    expect(presetIndexForKey('8')).toBe(7);
    expect(presetIndexForKey('9')).toBe(-1);
    expect(presetIndexForKey('0')).toBe(-1);
    expect(presetIndexForKey('a')).toBe(-1);
    expect(nextIndex(7)).toBe(0);
    expect(nextIndex(0)).toBe(1);
    expect(prevIndex(0)).toBe(7);
    expect(prevIndex(5)).toBe(4);
    expect(presetIndexForColor({ r: 255, g: 255, b: 0 })).toBe(5);
    expect(presetIndexForColor({ r: 254, g: 255, b: 0 })).toBe(-1);
  });
});

describe('paint', () => {
  const sizes: [number, number][] = [[1920, 1080], [1920, 1200], [3840, 2160]];
  for (const [w, h] of sizes) {
    for (const p of PRESETS) {
      it(`fills ${w}x${h} with ${p.hex}`, () => {
        const calls: unknown[][] = [];
        const mock: PaintTarget = {
          fillStyle: '',
          imageSmoothingEnabled: true,
          fillRect(...a) { calls.push([this.fillStyle, ...a]); },
        };
        paint(mock, w, h, parseHex(p.hex)!);
        expect(calls).toEqual([[p.hex, 0, 0, w, h]]);
        expect(mock.imageSmoothingEnabled).toBe(false);
      });
    }
  }
});

describe('gesture', () => {
  it('stepIndex handles presets and custom colours', async () => {
    const { stepIndex } = await import('./index');
    expect(stepIndex(0, 1)).toBe(1);
    expect(stepIndex(0, -1)).toBe(7);
    expect(stepIndex(7, 1)).toBe(0);
    expect(stepIndex(-1, 1)).toBe(0);
    expect(stepIndex(-1, -1)).toBe(7);
  });
  it('swipe-left/tap = next, swipe-right = previous, others ignored', async () => {
    const { installFakeDom } = await import('../_shared/testdom');
    const mod = (await import('./index')).default;
    const env = installFakeDom(1920, 1080, 1, { color: '#ff0000' });
    try {
      mod.mount(env.el, env.ctx);
      expect(env.huds.at(-1)).toContain('#ff0000');
      expect(mod.gesture!('swipe-left')).toBe(true);
      expect(env.huds.at(-1)).toContain('#00ff00');
      expect(mod.gesture!('tap')).toBe(true);
      expect(env.huds.at(-1)).toContain('#0000ff');
      expect(mod.gesture!('swipe-right')).toBe(true);
      expect(env.huds.at(-1)).toContain('#00ff00');
      expect(mod.gesture!('swipe-right')).toBe(true);
      expect(mod.gesture!('swipe-right')).toBe(true);
      expect(env.huds.at(-1)).toContain('#000000');
      expect(mod.gesture!('swipe-up')).toBe(false);
      expect(mod.gesture!('long-press')).toBe(false);
      mod.unmount();
    } finally { env.restore(); }
  });
  it('manifest documents the gestures', () => {
    expect(manifest.description).toContain('swipe left');
    expect(Object.keys(manifest.hotkeys)).toContain('gesture:swipe-left');
  });
});
