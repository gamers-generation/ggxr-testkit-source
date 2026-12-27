// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { DisplayDescriptor } from '../../app/shared';
import { buildRows, readMediaFlags } from '../tests/color/wide-colour/info';
import { colourReadout } from './colour-readout';
import { reportHtml, reportJson } from './quickreport';
import { analyse, type QuickInput } from './quickcheck';

const d = (id: number, label: string, extra: Partial<DisplayDescriptor> = {}): DisplayDescriptor => ({
  id, label, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, pixels: { width: 1920, height: 1080 }, scaleFactor: 1,
  refreshRate: 120, colorDepth: 24, primary: id === 1, internal: false, ...extra,
} as DisplayDescriptor);
const collect = (i: Parameters<typeof buildRows>[0]['display']) => buildRows({ flags: readMediaFlags((q) => ({ matches: q === '(color-gamut: srgb)' })), display: i, cssP3: true, cssRec2020: true });
const glasses = d(2, 'Beast', { identity: { makerName: 'VITURE', model: 'Beast', primaries: { r: [0.64, 0.33], g: [0.3, 0.6], b: [0.15, 0.06], white: [0.3127, 0.329] }, hdr: { maxLuminance: 600 } } });

describe('colour readout', () => {
  it('keeps EDID with the chosen display and the browser queries with this window', () => {
    const r = colourReadout(glasses, glasses, collect);
    expect(r.display.map((x) => x.label)).toEqual(expect.arrayContaining(['EDID display', 'EDID primaries xy (R, G, B, W)', 'EDID HDR metadata']));
    expect(r.screen.map((x) => x.label)).toEqual(expect.arrayContaining(['Browser reports widest gamut', 'color-gamut: p3', 'dynamic-range: high (HDR)']));
    expect(r.screen.some((x) => x.label.startsWith('EDID'))).toBe(false);
    expect(r.note).toBe('');
  });
  it('says so when this window is on another screen', () => {
    expect(colourReadout(glasses, d(1, 'Laptop panel'), collect).note).toContain('Laptop panel');
  });
  it('is part of the display report', () => {
    const colour = colourReadout(glasses, d(1, 'Laptop panel'), collect);
    const input: QuickInput = { display: { name: 'Beast', pixels: { width: 1920, height: 1080 }, refreshRate: 120, scaleFactor: 1, colorDepth: 24, primary: false, hdr: true }, measured: null, answers: {}, completed: true };
    const meta = { at: '2026-12-24T12:00:00.000Z', colour };
    const html = reportHtml(input, analyse(input), meta);
    expect(html).toContain('Gamut, HDR and EDID');
    expect(html).toContain('EDID HDR metadata');
    expect(html).toContain('not VITURE Beast');
    expect((reportJson(input, analyse(input), meta).colour as typeof colour).display.length).toBeGreaterThan(1);
    expect(reportJson(input, analyse(input), { at: meta.at }).colour).toBeUndefined();
  });
});
