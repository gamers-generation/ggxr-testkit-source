// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { decodePng, safeImageName } from './save-image';

function png(w = 2, h = 2): Buffer { const p = new PNG({ width: w, height: h }); p.data.fill(255); return PNG.sync.write(p); }

describe('decodePng', () => {
  it('accepts real PNG bytes, with or without a data URL prefix', () => {
    const b = png();
    expect(decodePng(b.toString('base64'))?.equals(b)).toBe(true);
    expect(decodePng('data:image/png;base64,' + b.toString('base64'))?.equals(b)).toBe(true);
  });
  it('rejects non-PNG, truncated, empty and non-string input', () => {
    expect(decodePng(Buffer.from('<html>hello world, not an image at all, sorry</html>').toString('base64'))).toBeNull();
    expect(decodePng(png().subarray(0, 40).toString('base64'))).toBeNull();
    expect(decodePng('')).toBeNull();
    expect(decodePng(5)).toBeNull();
    expect(decodePng('not base64 !!')).toBeNull();
    const jpgLike = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(80)]);
    expect(decodePng(jpgLike.toString('base64'))).toBeNull();
  });
});

describe('safeImageName', () => {
  it('strips folders, bad characters and the extension', () => {
    expect(safeImageName('..\\..\\evil:name?.png')).toBe('....evilname');
    expect(safeImageName('FOV 58 deg.PNG')).toBe('FOV 58 deg');
    expect(safeImageName('')).toBe('GGXR image');
    expect(safeImageName(null)).toBe('GGXR image');
    expect(safeImageName('///')).toBe('GGXR image');
  });
});
