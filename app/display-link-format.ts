// SPDX-License-Identifier: GPL-3.0-only
// Pure helpers for the link info (what the display actually receives): labels, the rational refresh, the one-line summary.
// No node, no electron: used by main, the panel and the tests.
import type { LinkReading } from './shared';

/** DISPLAYCONFIG_VIDEO_OUTPUT_TECHNOLOGY -> plain label. USB-C display output over DisplayPort alt mode is reported as DisplayPort. */
export function outputLabel(code: number): string {
  const c = code | 0; // INTERNAL (0x80000000) arrives as a negative int
  switch (c) {
    case 0: return 'VGA';
    case 1: return 'S-Video';
    case 2: return 'Composite';
    case 3: return 'Component';
    case 4: return 'DVI';
    case 5: return 'HDMI';
    case 6: return 'LVDS (internal)';
    case 8: return 'D-Jpn';
    case 9: return 'SDI';
    case 10: return 'DisplayPort';
    case 11: return 'DisplayPort (embedded)';
    case 12: return 'UDI';
    case 13: return 'UDI (embedded)';
    case 14: return 'SDTV dongle';
    case 15: return 'Miracast';
    case 16: return 'USB or other wired adapter';
    case 17: return 'Virtual display';
    case 18: return 'DisplayPort over USB4';
    case -2147483648: return 'Internal';
    case -1: return 'Other';
    default: return `Other (${c})`;
  }
}

/** DISPLAYCONFIG_COLOR_ENCODING. */
export function colourEncodingLabel(code: number): string {
  switch (code) {
    case 0: return 'RGB';
    case 1: return 'YCbCr 4:4:4';
    case 2: return 'YCbCr 4:2:2';
    case 3: return 'YCbCr 4:2:0';
    case 4: return 'Intensity';
    default: return `Encoding ${code}`;
  }
}

/** DISPLAYCONFIG_SCANLINE_ORDERING. */
export function scanLineLabel(code: number): LinkReading['scanLine'] {
  if (code === 1) return 'progressive';
  if (code >= 2 && code <= 3) return 'interlaced';
  return 'unspecified';
}

/** Rational (numerator / denominator) to Hz with 3 decimals; null for a zero or missing denominator. */
export function rationalHz(num: number, den: number): number | null {
  if (!(den > 0) || !(num > 0)) return null;
  return Math.round((num / den) * 1000) / 1000;
}

/** SDR white level: Windows reports 1000 = 80 nits. */
export function sdrWhiteNits(raw: number): number | null {
  if (!(raw > 0)) return null;
  return Math.round((raw / 1000) * 80);
}

const fmtHz = (hz: number): string => String(Math.round(hz * 1000) / 1000);

/** "DisplayPort · 1920×1080 @ 119.998 Hz · 10-bit · HDR off · SDR white 240 nits" */
export function linkLine(l: LinkReading): string {
  const parts = [
    l.output,
    `${l.width}×${l.height} @ ${fmtHz(l.hz)} Hz`,
    l.bitsPerColor > 0 ? `${l.bitsPerColor}-bit` : 'bit depth unknown',
    l.hdr ? 'HDR on' : 'HDR off',
  ];
  if (l.sdrWhiteNits !== undefined) parts.push(`SDR white ${l.sdrWhiteNits} nits`);
  return parts.join(' · ');
}

/** Scorecard entry data of kind 'link' (matches core LinkInfo, plus extra detail fields). */
export function linkEntryData(l: LinkReading): Record<string, unknown> {
  return {
    output: l.output, width: l.width, height: l.height, hz: l.hz, bitsPerColor: l.bitsPerColor, hdr: l.hdr,
    ...(l.sdrWhiteNits !== undefined ? { sdrWhiteNits: l.sdrWhiteNits } : {}),
    ...(l.colorEncoding ? { colorEncoding: l.colorEncoding } : {}),
    scanLine: l.scanLine, hdrSupported: l.hdrSupported, target: l.targetName,
    ...(l.totalWidth ? { totalWidth: l.totalWidth, totalHeight: l.totalHeight } : {}),
    ...(l.pixelClockMHz ? { pixelClockMHz: l.pixelClockMHz } : {}),
  };
}
