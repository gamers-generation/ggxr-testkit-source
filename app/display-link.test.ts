// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { colourEncodingLabel, linkEntryData, linkLine, outputLabel, rationalHz, scanLineLabel, sdrWhiteNits } from './display-link-format';
import { readingOf } from './display-link';

const base = {
  gdi: '\\\\.\\DISPLAY2', name: 'VITURE', tech: 10, pathHzN: 120000, pathHzD: 1000, pathScan: 1,
  haveMode: true, pixelRate: 297_000_000, vN: 119998, vD: 1000, hN: 0, hD: 0, aw: 1920, ah: 1080, tw: 2200, th: 1125, scan: 1,
  acOk: true, acBits: 1, acEnc: 0, bpc: 10, swOk: true, sdrRaw: 3000,
};

describe('link formatting', () => {
  it('labels the output technology (HDMI, DisplayPort, internal, USB, other)', () => {
    expect(outputLabel(5)).toBe('HDMI');
    expect(outputLabel(10)).toBe('DisplayPort');
    expect(outputLabel(11)).toBe('DisplayPort (embedded)');
    expect(outputLabel(0x80000000)).toBe('Internal');
    expect(outputLabel(-2147483648)).toBe('Internal');
    expect(outputLabel(16)).toMatch(/USB/);
    expect(outputLabel(-1)).toBe('Other');
    expect(outputLabel(99)).toBe('Other (99)');
  });
  it('rational refresh to 3 decimals', () => {
    expect(rationalHz(119998, 1000)).toBe(119.998);
    expect(rationalHz(60000, 1001)).toBe(59.94);
    expect(rationalHz(144000000, 1000000)).toBe(144);
    expect(rationalHz(1, 0)).toBeNull();
    expect(rationalHz(0, 1)).toBeNull();
  });
  it('SDR white: 1000 = 80 nits', () => {
    expect(sdrWhiteNits(1000)).toBe(80);
    expect(sdrWhiteNits(3000)).toBe(240);
    expect(sdrWhiteNits(0)).toBeNull();
  });
  it('colour encoding and scan line', () => {
    expect(colourEncodingLabel(0)).toBe('RGB');
    expect(colourEncodingLabel(3)).toBe('YCbCr 4:2:0');
    expect(scanLineLabel(1)).toBe('progressive');
    expect(scanLineLabel(2)).toBe('interlaced');
    expect(scanLineLabel(0)).toBe('unspecified');
  });
});

describe('readingOf', () => {
  it('builds the reading and the one-line summary', () => {
    const r = readingOf(base)!;
    expect(r).toMatchObject({ output: 'DisplayPort', width: 1920, height: 1080, hz: 119.998, bitsPerColor: 10, hdr: false, hdrSupported: true, sdrWhiteNits: 240, colorEncoding: 'RGB', scanLine: 'progressive', totalWidth: 2200, pixelClockMHz: 297 });
    expect(linkLine(r)).toBe('DisplayPort · 1920×1080 @ 119.998 Hz · 10-bit · HDR off · SDR white 240 nits');
  });
  it('HDR on when advancedColorEnabled (bit 1)', () => {
    const r = readingOf({ ...base, acBits: 3, bpc: 8 })!;
    expect(r.hdr).toBe(true);
    expect(linkLine(r)).toContain('8-bit · HDR on');
  });
  it('falls back to the path refresh when there is no target mode, and drops unreadable rows', () => {
    expect(readingOf({ ...base, haveMode: false, aw: 0, ah: 0 })).toBeNull(); // no active size without the target mode
    expect(readingOf({ ...base, haveMode: false, vN: 5, vD: 5 })!.hz).toBe(120);
    expect(readingOf({ ...base, vN: 0, vD: 0 })!.hz).toBe(120);
  });
  it('missing colour info does not invent values', () => {
    const r = readingOf({ ...base, acOk: false, swOk: false })!;
    expect(r.bitsPerColor).toBe(0);
    expect(r.sdrWhiteNits).toBeUndefined();
    expect(r.colorEncoding).toBeUndefined();
    expect(linkLine(r)).toContain('bit depth unknown');
  });
  it('scorecard data carries the core LinkInfo fields', () => {
    const d = linkEntryData(readingOf(base)!);
    expect(d).toMatchObject({ output: 'DisplayPort', width: 1920, height: 1080, hz: 119.998, bitsPerColor: 10, hdr: false, sdrWhiteNits: 240, colorEncoding: 'RGB' });
  });
});
