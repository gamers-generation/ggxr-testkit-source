// SPDX-License-Identifier: GPL-3.0-only
// Tiny synthetic container headers for the probe tests (no media data, no binary files in the repo).
import type { ReadAt } from './probe';

export const cat = (...parts: (Uint8Array | number[] | string)[]): Uint8Array => {
  const list = parts.map((p) => (typeof p === 'string' ? Uint8Array.from(p, (c) => c.charCodeAt(0)) : Uint8Array.from(p)));
  const out = new Uint8Array(list.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of list) { out.set(p, o); o += p.length; }
  return out;
};
export const u16 = (n: number): number[] => [(n >>> 8) & 255, n & 255];
export const u32 = (n: number): number[] => [...u16(n >>> 16), ...u16(n & 0xffff)];
const zero = (n: number): number[] => new Array<number>(n).fill(0);
export const box = (type: string, ...body: (Uint8Array | number[] | string)[]): Uint8Array => {
  const b = cat(...body);
  return cat(u32(b.length + 8), type, b);
};

export interface Mp4Spec {
  video?: { type: string; config?: Uint8Array; width: number; height: number; transfer?: number; fps?: number };
  audio?: { type: string; extra?: Uint8Array };
  seconds?: number;
  /** Put 'moov' after the media data (as cameras do). */
  moovLast?: boolean;
}

export const avcC = (profile: number, level: number): Uint8Array => box('avcC', [1, profile, 0, level, 0xff, 0xe0, 0]);
export const hvcC = (profile: number, level: number, depth: number): Uint8Array =>
  box('hvcC', [1, profile, ...u32(0x20000000), 0xb0, 0, 0, 0, 0, 0, level, 0xf0, 0, 0xfc, 0xfd, 0xf8 | (depth - 8), 0xf8, 0, 0, 0x0f, 0]);

const full = (type: string, ...body: (Uint8Array | number[] | string)[]): Uint8Array => box(type, u32(0), ...body);
const trak = (handler: string, entry: Uint8Array, scale: number, samples: number, delta: number): Uint8Array =>
  box('trak', box('mdia',
    full('mdhd', u32(0), u32(0), u32(scale), u32(samples * delta), u32(0)),
    full('hdlr', u32(0), handler, zero(13)),
    box('minf', box('stbl', full('stsd', u32(1), entry), full('stts', u32(1), u32(samples), u32(delta))))));

export function mp4(s: Mp4Spec): Uint8Array {
  const seconds = s.seconds ?? 10;
  const tracks: Uint8Array[] = [];
  if (s.video) {
    const v = s.video;
    const fps = v.fps ?? 30;
    const colr = v.transfer === undefined ? [] : [box('colr', 'nclx', u16(9), u16(v.transfer), u16(9), [0])];
    const entry = box(v.type, zero(6), u16(1), zero(16), u16(v.width), u16(v.height), zero(50), v.config ?? [], ...colr);
    tracks.push(trak('vide', entry, Math.round(fps * 1000), Math.round(fps * seconds), 1000));
  }
  if (s.audio) tracks.push(trak('soun', box(s.audio.type, zero(6), u16(1), zero(20), s.audio.extra ?? []), 48000, 100, 1024));
  const moov = box('moov', full('mvhd', u32(0), u32(0), u32(1000), u32(seconds * 1000), zero(80)), ...tracks);
  const ftyp = box('ftyp', 'isom', u32(0), 'isom');
  const mdat = box('mdat', zero(64));
  return s.moovLast ? cat(ftyp, mdat, moov) : cat(ftyp, moov, mdat);
}

/** An EBML element with a 4-byte length. */
export const ebml = (id: number[], ...body: (Uint8Array | number[] | string)[]): Uint8Array => {
  const b = cat(...body);
  return cat(id, [0x10 | (b.length >>> 24), (b.length >>> 16) & 255, (b.length >>> 8) & 255, b.length & 255], b);
};
const float64 = (n: number): number[] => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, n); return [...b]; };

export function mkv(o: { doc?: string; codec: string; transfer?: number; bits?: number; audio?: string; ms?: number; frameNs?: number }): Uint8Array {
  const colour = [
    ...(o.bits ? [ebml([0x55, 0xb2], [o.bits])] : []),
    ...(o.transfer !== undefined ? [ebml([0x55, 0xba], [o.transfer])] : []),
  ];
  const video = ebml([0xae], ebml([0x83], [1]), ebml([0x86], o.codec),
    ...(o.frameNs ? [ebml([0x23, 0xe3, 0x83], u32(o.frameNs))] : []),
    ebml([0xe0], ebml([0xb0], u16(3840)), ebml([0xba], u16(2160)), ...(colour.length ? [ebml([0x55, 0xb0], ...colour)] : [])));
  const audio = o.audio ? [ebml([0xae], ebml([0x83], [2]), ebml([0x86], o.audio))] : [];
  return cat(
    ebml([0x1a, 0x45, 0xdf, 0xa3], ebml([0x42, 0x82], o.doc ?? 'matroska')),
    ebml([0x18, 0x53, 0x80, 0x67],
      ebml([0x15, 0x49, 0xa9, 0x66], ebml([0x2a, 0xd7, 0xb1], u32(1_000_000)), ebml([0x44, 0x89], float64(o.ms ?? 5000))),
      ebml([0x16, 0x54, 0xae, 0x6b], video, ...audio),
      ebml([0x1f, 0x43, 0xb6, 0x75], zero(16))),
  );
}

export const reader = (b: Uint8Array): ReadAt => async (o, n) => b.subarray(o, o + n);

/** An 'hvcC' with a minimal Main10 SPS (no conformance window, one predicted reference set) and a VUI transfer. */
export function hvcCWithSps(transfer: number): Uint8Array {
  let bits = '';
  const u = (n: number, v: number): void => { bits += v.toString(2).padStart(n, '0').slice(-n); };
  const ue = (v: number): void => { const x = (v + 1).toString(2); bits += '0'.repeat(x.length - 1) + x; };
  u(4, 0); u(3, 0); u(1, 1); u(32, 0x02200000); u(32, 0); u(32, 0x99); // ids, profile_tier_level
  ue(0); ue(1); ue(320); ue(180); u(1, 0); ue(2); ue(2); ue(4); u(1, 1); ue(4); ue(2); ue(0);
  for (const v of [0, 3, 0, 3, 0, 0]) ue(v);
  u(1, 0); u(2, 3); u(1, 0);
  ue(2); ue(1); ue(0); ue(0); u(1, 1); // set 0: one picture
  u(1, 1); u(1, 0); ue(0); u(1, 1); u(1, 1); // set 1: predicted from set 0
  u(1, 0); u(2, 3); u(1, 1); // no long-term, VUI present
  u(1, 0); u(1, 0); u(1, 1); u(3, 5); u(1, 0); u(1, 1); u(8, 9); u(8, transfer); u(8, 9);
  u(1, 1); bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const bytes: number[] = [0x42, 0x01];
  for (let i = 0, zeros = 0; i < bits.length; i += 8) {
    const b = parseInt(bits.slice(i, i + 8), 2);
    if (zeros >= 2 && b <= 3) { bytes.push(3); zeros = 0; }
    zeros = b === 0 ? zeros + 1 : 0;
    bytes.push(b);
  }
  const base = [...hvcC(2, 60, 10).subarray(8, 30)];
  return box('hvcC', base, [1, 0xa1, 0, 1], u16(bytes.length), bytes);
}
