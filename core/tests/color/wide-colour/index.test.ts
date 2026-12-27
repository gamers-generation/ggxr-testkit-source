// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { DISCLAIMER, DISCLAIMER_ANDROID, SWATCHES, buildRows, primariesAreaPct, readMediaFlags, triArea, widestGamut } from './info';
import manifest from './manifest.json';
import mod from './index';
import type { DisplayInfo } from '../../../types';

const mmFrom = (set: string[]) => (q: string) => ({ matches: set.includes(q) });
const disp: DisplayInfo = { width: 1920, height: 1080, dpr: 1, hz: 60, hdr: false, gamut: 'srgb' };

describe('media flags', () => {
  it('reads each query', () => {
    const f = readMediaFlags(mmFrom(['(color-gamut: srgb)', '(color-gamut: p3)', '(dynamic-range: high)']));
    expect(f).toEqual({ srgb: true, p3: true, rec2020: false, dynamicRangeHigh: true, videoDynamicRangeHigh: false });
    expect(widestGamut(f)).toBe('p3');
  });
  it('null matchMedia and throwing matchMedia give unknown', () => {
    expect(readMediaFlags(null).srgb).toBeNull();
    expect(readMediaFlags(() => { throw new Error('x'); }).p3).toBeNull();
    expect(widestGamut(readMediaFlags(null))).toBe('unknown');
    expect(widestGamut(readMediaFlags(mmFrom(['(color-gamut: rec2020)'])))).toBe('rec2020');
  });
});

describe('rows', () => {
  const flags = readMediaFlags(mmFrom(['(color-gamut: srgb)']));
  it('works without identity', () => {
    const rows = buildRows({ flags, display: disp, cssP3: true, cssRec2020: null });
    const by = Object.fromEntries(rows.map((r) => [r.label, r]));
    expect(by['Browser reports widest gamut'].value).toBe('sRGB');
    expect(by['color-gamut: p3']).toMatchObject({ value: 'no', level: 'no' });
    expect(by['color-gamut: srgb']).toMatchObject({ value: 'yes', level: 'ok' });
    expect(by['CSS color(rec2020) supported']).toMatchObject({ value: 'unknown', level: 'na' });
    expect(rows.some((r) => r.label.startsWith('EDID'))).toBe(false);
  });
  it('includes optional identity data', () => {
    const rows = buildRows({
      flags, cssP3: true, cssRec2020: true,
      display: {
        ...disp,
        identity: {
          makerName: 'VITURE', model: 'Pro',
          primaries: { r: [0.64, 0.33], g: [0.30, 0.60], b: [0.15, 0.06], white: [0.3127, 0.329] },
          hdr: { maxLuminance: 600, minLuminance: 0.01 },
        },
      },
    });
    const by = Object.fromEntries(rows.map((r) => [r.label, r.value]));
    expect(by['EDID display']).toBe('VITURE Pro');
    expect(by['EDID triangle area vs sRGB / P3 / 2020']).toContain('100% / 74%');
    expect(by['EDID HDR metadata']).toBe('max 600 nits, min 0.01 nits');
  });
  it('triangle area math', () => {
    expect(triArea([0, 0], [1, 0], [0, 1])).toBeCloseTo(0.5);
    expect(primariesAreaPct({ r: [0.708, 0.292], g: [0.170, 0.797], b: [0.131, 0.046], white: [0.3127, 0.329] })['Rec.2020']).toBe(100);
  });
});

describe('swatches and manifest', () => {
  it('swatch CSS values are the documented ones', () => {
    expect(SWATCHES.map((s) => s.css)).toEqual(['#ff0000', 'color(display-p3 1 0 0)', 'color(rec2020 1 0 0)']);
    for (const s of SWATCHES) expect(manifest.description).toContain(s.css);
  });
  it('the Android note does not blame the display; the Windows wording is unchanged', () => {
    expect(DISCLAIMER).toBe('Viewer, not a measurement. The three swatches are sRGB, Display P3 and Rec.2020 red. If the three reds look identical, the display or the colour pipeline is limited to sRGB (or the OS is clamping).');
    expect(DISCLAIMER_ANDROID).toContain('This app on Android may show colours only in sRGB');
    expect(DISCLAIMER_ANDROID).toContain('do not prove the display is sRGB-only');
  });
  it('manifest states it is a viewer', () => {
    expect(manifest.id).toBe('wide-colour');
    expect(manifest.category).toBe('color');
    expect(manifest.description).toMatch(/NOT a measurement/);
    expect(typeof mod.mount).toBe('function');
  });
});
