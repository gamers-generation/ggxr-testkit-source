// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makerName, maskSerial, parseEdid } from './edid';
import { isKnownXrGlasses } from './xr-makers';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'edid');
const load = (code: string) => new Uint8Array(fs.readFileSync(path.join(dir, `${code}.bin`)));

describe('parseEdid on real fixtures', () => {
  it('Owl3D Shift (RTK2700)', () => {
    const id = parseEdid(load('RTK2700'));
    expect(id.makerCode).toBe('RTK');
    expect(id.makerName).toBe('Realtek');
    expect(id.productCode).toBe('RTK2700');
    expect(id.model).toBe('Owl3D Shift');
    expect(id.nativeMode).toEqual({ width: 3840, height: 2160, hz: 60.025 });
    expect(id.reportedSizeCm).toEqual({ w: 34, h: 20 });
    expect(id.primaries?.white[0]).toBeCloseTo(0.3135, 4);
    expect(id.hdr?.eotfs).toContain('PQ');
    expect(id.hdr?.maxLuminance).toBeGreaterThan(400);
    expect(id.modes?.some((m) => m.width === 1920 && m.height === 1080 && m.hz > 143)).toBe(true);
    expect(id.isKnownXrGlasses).toBeUndefined();
  });

  it('Samsung S90D (SAM74FA) has PQ and HLG', () => {
    const id = parseEdid(load('SAM74FA'));
    expect(id.makerCode).toBe('SAM');
    expect(id.productCode).toBe('SAM74FA');
    expect(id.model).toBe('S90D');
    expect(id.nativeMode).toEqual({ width: 3840, height: 2160, hz: 60 });
    expect(id.reportedSizeCm).toEqual({ w: 121, h: 68 });
    expect(id.primaries).toBeDefined();
    expect(id.hdr?.eotfs).toEqual(expect.arrayContaining(['SDR', 'PQ', 'HLG']));
    expect(id.modes?.some((m) => m.width === 3840 && m.height === 2160 && m.hz === 120)).toBe(true);
    // modes are unique and sorted largest first
    const keys = id.modes!.map((m) => `${m.width}x${m.height}@${Math.round(m.hz)}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(id.modes![0].width).toBeGreaterThanOrEqual(id.modes![id.modes!.length - 1].width);
  });

  it('VITURE (VIT0120) is flagged as XR glasses', () => {
    const id = parseEdid(load('VIT0120'));
    expect(id.makerCode).toBe('VIT');
    expect(id.makerName).toBe('VITURE');
    expect(id.productCode).toBe('VIT0120');
    expect(id.model).toBe('VITURE Beast');
    expect(id.nativeMode).toEqual({ width: 1920, height: 1080, hz: 60 });
    expect(id.reportedSizeCm).toEqual({ w: 50, h: 31 });
    expect(id.primaries).toBeDefined();
    expect(id.isKnownXrGlasses).toBe(true);
  });

  it('ASUS ROG XREAL R1 (AUSAA49) is flagged via model', () => {
    const id = parseEdid(load('AUSAA49'));
    expect(id.makerName).toBe('ASUS');
    expect(id.model).toBe('ROG XREAL R1');
    expect(id.nativeMode).toEqual({ width: 1920, height: 1080, hz: 120 });
    expect(id.isKnownXrGlasses).toBe(true);
  });

  it('fixtures carry no serial number', () => {
    for (const code of ['RTK2700', 'SAM74FA', 'VIT0120', 'AUSAA49', 'TCL03D4']) {
      expect(parseEdid(load(code)).serialMasked ?? '').toBe('');
    }
  });

  it('fixture checksums are valid', () => {
    for (const code of ['RTK2700', 'SAM74FA', 'VIT0120']) {
      const b = load(code);
      for (let o = 0; o < b.length; o += 128) {
        let s = 0;
        for (let i = 0; i < 128; i++) s += b[o + i];
        expect(s & 255).toBe(0);
      }
    }
  });
});

describe('parseEdid robustness', () => {
  it('returns {} for empty / tiny / garbage input', () => {
    expect(parseEdid(new Uint8Array(0))).toEqual({});
    expect(parseEdid(new Uint8Array(5))).toEqual({});
    expect(parseEdid(new Uint8Array(128).fill(0x55))).toEqual({});
  });
  it('returns the parseable prefix when truncated', () => {
    const id = parseEdid(load('VIT0120').slice(0, 24));
    expect(id.productCode).toBe('VIT0120');
    expect(id.reportedSizeCm).toEqual({ w: 50, h: 31 });
    expect(id.model).toBeUndefined();
    expect(id.nativeMode).toBeUndefined();
  });
  it('truncated at any length does not throw', () => {
    for (let n = 0; n < 520; n += 7) expect(() => parseEdid(load('SAM74FA').slice(0, n))).not.toThrow();
  });
  it('ignores a bad checksum', () => {
    const b = load('VIT0120').slice();
    b[127] ^= 0xff;
    const id = parseEdid(b);
    expect(id.model).toBe('VITURE Beast');
    expect(id.nativeMode?.width).toBe(1920);
  });
  it('masks serials', () => {
    expect(maskSerial('ABCDEF1234')).toBe('••••••••34');
    expect(maskSerial('12')).toBe('••');
    expect(maskSerial('')).toBe('');
  });
  it('reads a numeric serial from the base block and masks it', () => {
    const b = load('VIT0120').slice();
    b[12] = 0x78; b[13] = 0x56; b[14] = 0x34; b[15] = 0x12; // 305419896
    expect(parseEdid(b).serialMasked).toBe('•••••••96');
  });
});

describe('makerName / xr makers', () => {
  it('knows common PNP codes', () => {
    expect(makerName('SAM')).toBe('Samsung');
    expect(makerName('gsm')).toBe('LG');
    expect(makerName('DEL')).toBe('Dell');
    expect(makerName('ZZZ')).toBeUndefined();
  });
  it('matches XR glasses by code and by model, not monitors', () => {
    expect(isKnownXrGlasses({ makerCode: 'VIT' })).toBe(true);
    expect(isKnownXrGlasses({ model: 'XREAL One Pro' })).toBe(true);
    expect(isKnownXrGlasses({ model: 'Air 2 Ultra' })).toBe(true);
    expect(isKnownXrGlasses({ model: 'Rokid Max' })).toBe(true);
    expect(isKnownXrGlasses({ model: 'RayNeo X2' })).toBe(true);
    expect(isKnownXrGlasses({ makerCode: 'SAM', productCode: 'SAM74FA', model: 'S90D' })).toBe(false);
    expect(isKnownXrGlasses({ model: 'Fairway 27' })).toBe(false);
  });
});
