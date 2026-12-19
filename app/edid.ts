// SPDX-License-Identifier: GPL-3.0-only
// Pure EDID parser (no Node/Electron imports). parseEdid never throws: it returns whatever is parseable.
import type { DisplayIdentity } from '../core/types';
import { isKnownXrGlasses } from './xr-makers';

type Mode = { width: number; height: number; hz: number };

/** Common PNP manufacturer codes (display makers and XR glasses). */
const MAKER_NAMES: Record<string, string> = {
  SAM: 'Samsung', SEC: 'Samsung', LGD: 'LG Display', GSM: 'LG', LGE: 'LG', AUS: 'ASUS', DEL: 'Dell', ACR: 'Acer',
  BNQ: 'BenQ', TCL: 'TCL', RTK: 'Realtek', VIT: 'VITURE', AOC: 'AOC', MSI: 'MSI', GBT: 'Gigabyte', HWP: 'HP',
  HPN: 'HP', LEN: 'Lenovo', PHL: 'Philips', SNY: 'Sony', PNP: 'Generic', VSC: 'ViewSonic', NEC: 'NEC',
  EIZ: 'EIZO', APP: 'Apple', BOE: 'BOE', AUO: 'AU Optronics', CMN: 'Chimei Innolux', IVO: 'InfoVision',
  SHP: 'Sharp', MEI: 'Panasonic', HSD: 'HannStar', CSO: 'CSOT', MEG: 'Mega',
  XRE: 'XREAL', NRE: 'Nreal', RYN: 'RayNeo', INM: 'INMO', ROK: 'Rokid', CRX: 'Crestron', LNX: 'Lenovo',
  TSB: 'Toshiba', HIS: 'Hisense', XMI: 'Xiaomi', KOG: 'Koganei', MAX: 'Maxdata',
};

export function makerName(code: string | undefined): string | undefined {
  return code ? MAKER_NAMES[code.toUpperCase()] : undefined;
}

// CTA-861 video identification codes: [width, height, hz] for common progressive formats.
const VIC: Record<number, [number, number, number]> = {
  1: [640, 480, 60], 2: [720, 480, 59.94], 3: [720, 480, 59.94], 4: [1280, 720, 60], 16: [1920, 1080, 60],
  17: [720, 576, 50], 18: [720, 576, 50], 19: [1280, 720, 50], 31: [1920, 1080, 50], 32: [1920, 1080, 24],
  33: [1920, 1080, 25], 34: [1920, 1080, 30], 41: [1280, 720, 100], 47: [1280, 720, 120], 60: [1280, 720, 24],
  61: [1280, 720, 25], 62: [1280, 720, 30], 63: [1920, 1080, 120], 64: [1920, 1080, 100],
  93: [3840, 2160, 24], 94: [3840, 2160, 25], 95: [3840, 2160, 30], 96: [3840, 2160, 50], 97: [3840, 2160, 60],
  98: [4096, 2160, 24], 99: [4096, 2160, 25], 100: [4096, 2160, 30], 101: [4096, 2160, 50], 102: [4096, 2160, 60],
  114: [3840, 2160, 48], 115: [4096, 2160, 48], 117: [3840, 2160, 100], 118: [3840, 2160, 120],
  119: [3840, 2160, 100], 120: [3840, 2160, 120], 121: [5120, 2160, 24], 122: [5120, 2160, 25],
  123: [5120, 2160, 30], 124: [5120, 2160, 48], 125: [5120, 2160, 50], 126: [5120, 2160, 60],
  127: [5120, 2160, 100], 193: [5120, 2160, 120], 194: [7680, 4320, 24], 195: [7680, 4320, 25],
  196: [7680, 4320, 30], 197: [7680, 4320, 48], 198: [7680, 4320, 50], 199: [7680, 4320, 60],
};

const r = (v: number, d: number): number => { const k = 10 ** d; return Math.round(v * k) / k; };

/** Keep the last two characters, replace the rest with bullets. */
export function maskSerial(s: string): string {
  const t = s.trim();
  if (!t) return '';
  if (t.length <= 2) return '•'.repeat(t.length);
  return '•'.repeat(t.length - 2) + t.slice(-2);
}

function ascii(b: Uint8Array, from: number, to: number): string {
  let s = '';
  for (let i = from; i < to && i < b.length; i++) {
    if (b[i] === 0x0a) break;
    s += b[i] >= 0x20 && b[i] < 0x7f ? String.fromCharCode(b[i]) : '';
  }
  return s.trim();
}

function addMode(list: Mode[], m: Mode): void {
  if (m.width > 0 && m.height > 0 && m.hz > 0) list.push(m);
}

function parseDtd(b: Uint8Array, o: number): (Mode & { interlaced: boolean }) | undefined {
  if (o + 18 > b.length) return undefined;
  const clock = (b[o] | (b[o + 1] << 8)) * 10_000; // Hz
  if (clock === 0) return undefined;
  const ha = b[o + 2] | ((b[o + 4] & 0xf0) << 4);
  const hb = b[o + 3] | ((b[o + 4] & 0x0f) << 8);
  const va = b[o + 5] | ((b[o + 7] & 0xf0) << 4);
  const vb = b[o + 6] | ((b[o + 7] & 0x0f) << 8);
  const total = (ha + hb) * (va + vb);
  if (!ha || !va || !total) return undefined;
  return { width: ha, height: va, hz: r(clock / total, 3), interlaced: (b[o + 17] & 0x80) !== 0 };
}

function parseCta(b: Uint8Array, o: number, modes: Mode[], id: DisplayIdentity): void {
  const dtdOff = b[o + 2];
  const end = Math.min(o + 128, o + (dtdOff >= 4 ? dtdOff : 4), b.length);
  let p = o + 4;
  while (p < end) {
    const tag = b[p] >> 5;
    const len = b[p] & 31;
    const d = p + 1;
    if (d + len > b.length) break;
    if (tag === 2) {
      for (let i = 0; i < len; i++) {
        const raw = b[d + i];
        const v = VIC[raw & 0x80 && (raw & 0x7f) <= 64 ? raw & 0x7f : raw]; // native flag only applies to VIC 1-64
        if (v) addMode(modes, { width: v[0], height: v[1], hz: v[2] });
      }
    } else if (tag === 7 && len >= 2 && b[d] === 6) {
      // HDR static metadata data block
      const eotfBits = len >= 3 ? b[d + 1] : 0;
      const eotfs: string[] = [];
      if (eotfBits & 1) eotfs.push('SDR');
      if (eotfBits & 2) eotfs.push('HDR-traditional');
      if (eotfBits & 4) eotfs.push('PQ');
      if (eotfBits & 8) eotfs.push('HLG');
      const hdr: NonNullable<DisplayIdentity['hdr']> = { eotfs };
      const lum = (cv: number): number => r(50 * 2 ** (cv / 32), 1);
      let maxL = 0;
      if (len >= 5 && b[d + 3] > 0) { maxL = lum(b[d + 3]); hdr.maxLuminance = maxL; }
      if (len >= 6 && b[d + 4] > 0) hdr.maxFrameAvg = lum(b[d + 4]);
      if (len >= 7 && b[d + 5] > 0 && maxL > 0) hdr.minLuminance = r(maxL * (b[d + 5] / 255) ** 2 / 100, 4);
      id.hdr = hdr;
    }
    p += len + 1;
  }
  // Extra detailed timings after the data blocks.
  if (dtdOff >= 4) {
    for (let q = o + dtdOff; q + 18 <= o + 127 && q + 18 <= b.length; q += 18) {
      if (b[q] === 0 && b[q + 1] === 0) break;
      const m = parseDtd(b, q);
      if (m && !m.interlaced) addMode(modes, { width: m.width, height: m.height, hz: m.hz });
    }
  }
}

const STD_ASPECT: [number, number][] = [[16, 10], [4, 3], [5, 4], [16, 9]];

const EST1: [number, number, number][] = [
  [800, 600, 60], [800, 600, 56], [640, 480, 75], [640, 480, 72], [640, 480, 67], [640, 480, 60], [720, 400, 88], [720, 400, 70],
]; // bit0..bit7 of byte 35
const EST2: [number, number, number][] = [
  [1280, 1024, 75], [1024, 768, 75], [1024, 768, 70], [1024, 768, 60], [0, 0, 0], [832, 624, 75], [800, 600, 75], [800, 600, 72],
]; // bit0..bit7 of byte 36 (bit4 = 1024x768 87 Hz interlaced, ignored)

/** Parse a raw EDID (128 bytes base block + optional extensions). Tolerates truncation and bad checksums. */
export function parseEdid(bytes: Uint8Array): DisplayIdentity {
  const b = bytes;
  const id: DisplayIdentity = {};
  if (!b || b.length < 12) return id;
  const header = [0, 255, 255, 255, 255, 255, 255, 0].every((v, i) => b[i] === v);
  if (!header) return id; // a missing/garbled header means this is not an EDID at all

  const mw = (b[8] << 8) | b[9];
  const letters = [10, 5, 0].map((s) => (mw >> s) & 31);
  if (letters.every((c) => c >= 1 && c <= 26)) {
    id.makerCode = letters.map((c) => String.fromCharCode(64 + c)).join('');
    const mn = makerName(id.makerCode);
    if (mn) id.makerName = mn;
    const pc = b[10] | (b[11] << 8);
    id.productCode = id.makerCode + pc.toString(16).toUpperCase().padStart(4, '0');
  }

  if (b.length >= 18) {
    const yr = b[17] + 1990;
    if (b[17] > 0 && yr >= 1990 && yr <= 2100) id.year = yr;
  }
  if (b.length >= 23 && b[21] > 0 && b[22] > 0) id.reportedSizeCm = { w: b[21], h: b[22] };

  if (b.length >= 35) {
    const pt = (hi: number, lo: number): number => r(((hi << 2) | lo) / 1024, 4);
    const l1 = b[25], l2 = b[26];
    const prim = {
      r: [pt(b[27], (l1 >> 6) & 3), pt(b[28], (l1 >> 4) & 3)] as [number, number],
      g: [pt(b[29], (l1 >> 2) & 3), pt(b[30], l1 & 3)] as [number, number],
      b: [pt(b[31], (l2 >> 6) & 3), pt(b[32], (l2 >> 4) & 3)] as [number, number],
      white: [pt(b[33], (l2 >> 2) & 3), pt(b[34], l2 & 3)] as [number, number],
    };
    if (prim.r[0] + prim.g[0] + prim.b[0] + prim.white[0] > 0) id.primaries = prim;
  }

  const modes: Mode[] = [];
  let serialText = '';
  let model = '';
  let native: Mode | undefined;

  if (b.length >= 54) {
    // Detailed timing / monitor descriptors in the base block.
    for (let d = 54; d + 18 <= 126 && d + 18 <= b.length; d += 18) {
      if (b[d] === 0 && b[d + 1] === 0) {
        if (b[d + 3] === 0xfc) model = ascii(b, d + 5, d + 18);
        else if (b[d + 3] === 0xff) serialText = ascii(b, d + 5, d + 18);
      } else {
        const m = parseDtd(b, d);
        if (m) {
          if (!native && !m.interlaced) native = { width: m.width, height: m.height, hz: m.hz };
          if (!m.interlaced) addMode(modes, { width: m.width, height: m.height, hz: m.hz });
        }
      }
    }
  }
  if (model) id.model = model;
  if (native) id.nativeMode = native;

  if (b.length >= 37) {
    for (let i = 0; i < 8; i++) {
      if (b[35] & (1 << i)) { const e = EST1[i]; addMode(modes, { width: e[0], height: e[1], hz: e[2] }); }
      if (b[36] & (1 << i)) { const e = EST2[i]; addMode(modes, { width: e[0], height: e[1], hz: e[2] }); }
    }
  }
  if (b.length >= 54) {
    for (let i = 0; i < 8; i++) {
      const b0 = b[38 + i * 2], b1 = b[39 + i * 2];
      if ((b0 === 0x01 && b1 === 0x01) || b0 === 0 || b0 === 0x20 && b1 === 0x20) continue;
      const width = (b0 + 31) * 8;
      const [an, ad] = STD_ASPECT[(b1 >> 6) & 3];
      addMode(modes, { width, height: Math.round((width * ad) / an), hz: (b1 & 63) + 60 });
    }
  }

  const ext = b.length >= 128 ? Math.min(b[126], Math.floor(b.length / 128) - 1) : 0;
  for (let k = 1; k <= ext; k++) {
    const o = k * 128;
    if (b[o] === 0x02 && o + 4 <= b.length) parseCta(b, o, modes, id);
  }

  // Dedupe on width x height x rounded refresh; the first (exact DTD) entry wins.
  const seen = new Set<string>();
  const uniq: Mode[] = [];
  for (const m of modes) {
    const key = `${m.width}x${m.height}@${Math.round(m.hz)}`;
    if (!seen.has(key)) { seen.add(key); uniq.push(m); }
  }
  uniq.sort((a, c) => c.width - a.width || c.height - a.height || c.hz - a.hz);
  if (uniq.length) id.modes = uniq;

  let serial = serialText;
  if (!serial && b.length >= 16) {
    const n = (b[12] | (b[13] << 8) | (b[14] << 16) | (b[15] << 24)) >>> 0;
    if (n !== 0 && n !== 0x01010101) serial = String(n);
  }
  const masked = maskSerial(serial);
  if (masked) id.serialMasked = masked;

  if (isKnownXrGlasses(id)) id.isKnownXrGlasses = true;
  return id;
}
