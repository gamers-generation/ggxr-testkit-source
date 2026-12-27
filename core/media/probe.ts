// SPDX-License-Identifier: GPL-3.0-only
// Reads what a media file says about itself from its container headers: MP4/MOV, MKV/WebM, MP3, WAV, FLAC, Ogg.
// Pure (bytes come from a callback), so it runs in the main process, the Android page and unit tests. It never decodes
// or converts. A field the headers do not carry stays undefined (shown as "unknown"): nothing is guessed. In particular
// HDR comes only from the file's colour information (MP4 colr / vpcC, Matroska Colour, and for HEVC the sequence
// parameter set in the codec record), not from the codec or the name. For other codecs, colour information that exists
// only inside the video bitstream is not read.

import { hvccTransfer } from './hevc-sps';

export type ReadAt = (offset: number, length: number) => Promise<Uint8Array>;
export type HdrKind = 'pq' | 'hlg' | 'sdr' | 'unknown';

export interface VideoTrack {
  codec: string;          // 'h264' | 'hevc' | 'av1' | 'vp9' | ... or the container's own id
  codecString?: string;   // RFC 6381, e.g. 'hvc1.2.4.L153.B0'
  width?: number; height?: number; fps?: number; bitDepth?: number;
  /** ITU-T H.273 transfer characteristic (16 = PQ, 18 = HLG). */
  transfer?: number;
}
export interface AudioTrack { codec: string; codecString?: string }
export interface Probe {
  container: 'mp4' | 'mkv' | 'webm' | 'mp3' | 'wav' | 'flac' | 'ogg' | 'unknown';
  video?: VideoTrack;
  audio?: AudioTrack;
  durationSec?: number;
  hdr: HdrKind;
}

/** Largest header block read into memory (an MP4 'moov' of a very long film is a few MB). */
export const MAX_HEADER_BYTES = 32 * 1024 * 1024;

export function hdrOf(v: VideoTrack | undefined): HdrKind {
  if (!v) return 'unknown';
  if (v.transfer === 16 || v.transfer === 18) return v.transfer === 16 ? 'pq' : 'hlg';
  if (v.bitDepth === 8) return 'sdr';
  if (v.transfer !== undefined && v.transfer !== 2 && v.transfer !== 0) return 'sdr'; // 0 reserved, 2 unspecified
  return 'unknown';
}

const td = new TextDecoder('utf-8');
const str = (b: Uint8Array, o: number, n: number): string => String.fromCharCode(...b.subarray(o, o + n));
const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u16 = (b: Uint8Array, o: number): number => view(b).getUint16(o);
const u32 = (b: Uint8Array, o: number): number => view(b).getUint32(o);
const u64 = (b: Uint8Array, o: number): number => u32(b, o) * 0x1_0000_0000 + u32(b, o + 4);
const hex2 = (n: number): string => n.toString(16).padStart(2, '0').toUpperCase();
const pad2 = (n: number): string => String(n).padStart(2, '0');
const round3 = (n: number): number => Math.round(n * 1000) / 1000;

// ---- codec configuration records (shared by MP4 and Matroska) -----------------------------------------------------------

function avcConfig(c: Uint8Array, v: VideoTrack, tag = 'avc1'): void {
  if (c.length < 4) return;
  const profile = c[1];
  v.codecString = `${tag}.${hex2(profile)}${hex2(c[2])}${hex2(c[3])}`;
  if (profile === 66 || profile === 77 || profile === 88 || profile === 100) { v.bitDepth = 8; return; }
  // High 10 and up: the depth sits after the parameter sets.
  let o = 5;
  for (let set = 0; set < 2 && o < c.length; set++) {
    let n = set === 0 ? c[o] & 0x1f : c[o];
    o++;
    for (; n > 0 && o + 2 <= c.length; n--) o += 2 + u16(c, o);
  }
  if (o + 2 <= c.length) v.bitDepth = (c[o + 1] & 7) + 8;
}

function hevcConfig(c: Uint8Array, v: VideoTrack, tag = 'hvc1'): void {
  if (c.length < 19) return;
  const space = ['', 'A', 'B', 'C'][c[1] >> 6];
  const tier = c[1] & 0x20 ? 'H' : 'L';
  let compat = u32(c, 2);
  let reversed = 0;
  for (let i = 0; i < 32; i++) { reversed = ((reversed << 1) | (compat & 1)) >>> 0; compat >>>= 1; }
  const constraints = Array.from(c.subarray(6, 12));
  while (constraints.length && constraints[constraints.length - 1] === 0) constraints.pop();
  v.codecString = [`${tag}.${space}${c[1] & 0x1f}`, reversed.toString(16).toUpperCase(), `${tier}${c[12]}`, ...constraints.map((x) => x.toString(16).toUpperCase())].join('.');
  v.bitDepth = (c[17] & 7) + 8;
  const transfer = hvccTransfer(c);
  if (transfer !== undefined) v.transfer = transfer; // the container's colour information, read later, wins
}

function av1Config(c: Uint8Array, v: VideoTrack): void {
  if (c.length < 3) return;
  const profile = c[1] >> 5;
  const depth = c[2] & 0x40 ? (profile === 2 && c[2] & 0x20 ? 12 : 10) : 8;
  v.bitDepth = depth;
  v.codecString = `av01.${profile}.${pad2(c[1] & 0x1f)}${c[2] & 0x80 ? 'H' : 'M'}.${pad2(depth)}`;
}

const vp9String = (profile: number, level: number, depth: number): string => `vp09.${pad2(profile)}.${pad2(level)}.${pad2(depth)}`;

// ---- MP4 / MOV ----------------------------------------------------------------------------------------------------------

interface Box { type: string; body: Uint8Array }

function boxes(b: Uint8Array): Box[] {
  const out: Box[] = [];
  let o = 0;
  while (o + 8 <= b.length) {
    let size = u32(b, o);
    let head = 8;
    if (size === 1) { if (o + 16 > b.length) break; size = u64(b, o + 8); head = 16; }
    else if (size === 0) size = b.length - o;
    if (size < head || o + size > b.length) break;
    out.push({ type: str(b, o + 4, 4), body: b.subarray(o + head, o + size) });
    o += size;
  }
  return out;
}
const child = (b: Uint8Array | undefined, type: string): Uint8Array | undefined => (b ? boxes(b).find((x) => x.type === type)?.body : undefined);

/** mvhd / mdhd: timescale and duration (undefined when the field is "unknown", all ones). */
function timing(b: Uint8Array | undefined): { scale: number; duration?: number } | undefined {
  if (!b || b.length < 20) return undefined;
  const v1 = b[0] === 1;
  if (v1 && b.length < 32) return undefined;
  const scale = u32(b, v1 ? 20 : 12);
  const raw = v1 ? u64(b, 24) : u32(b, 16);
  const none = v1 ? raw >= 2 ** 63 : raw === 0xffffffff;
  return { scale, ...(!none && raw > 0 ? { duration: raw } : {}) };
}

const MP4_VIDEO: Record<string, string> = {
  avc1: 'h264', avc3: 'h264', hvc1: 'hevc', hev1: 'hevc', dvh1: 'dolby-vision', dvhe: 'dolby-vision', av01: 'av1', vp09: 'vp9',
  vp08: 'vp8', mp4v: 'mpeg4', encv: 'encrypted', apch: 'prores', apcn: 'prores', apcs: 'prores', apco: 'prores', ap4h: 'prores', ap4x: 'prores', jpeg: 'mjpeg',
};

function visualEntry(type: string, e: Uint8Array): VideoTrack {
  const v: VideoTrack = { codec: MP4_VIDEO[type] ?? type.trim() };
  if (e.length < 78) return v;
  if (u16(e, 24)) v.width = u16(e, 24);
  if (u16(e, 26)) v.height = u16(e, 26);
  const inner = boxes(e.subarray(78));
  const get = (t: string): Uint8Array | undefined => inner.find((x) => x.type === t)?.body;
  const avcC = get('avcC'); const hvcC = get('hvcC'); const av1C = get('av1C'); const vpcC = get('vpcC');
  if (avcC) avcConfig(avcC, v, type === 'avc3' ? 'avc3' : 'avc1');
  if (hvcC) hevcConfig(hvcC, v, type === 'hev1' || type === 'dvhe' ? 'hev1' : 'hvc1');
  if (av1C) av1Config(av1C, v);
  if (vpcC && vpcC.length >= 10) {
    v.bitDepth = vpcC[6] >> 4;
    v.codecString = vp9String(vpcC[4], vpcC[5], v.bitDepth);
    if (vpcC[8] !== 2) v.transfer = vpcC[8];
  }
  const colr = get('colr');
  if (colr && colr.length >= 10 && (str(colr, 0, 4) === 'nclx' || str(colr, 0, 4) === 'nclc')) v.transfer = u16(colr, 6);
  if (!v.codecString) v.codecString = type === 'vp08' ? 'vp8' : type.trim();
  return v;
}

/** The MPEG-4 descriptor inside 'esds' (found by name: QuickTime nests it inside 'wave'). */
function esds(e: Uint8Array): AudioTrack | undefined {
  let at = -1;
  for (let i = 0; i + 4 <= e.length; i++) if (e[i] === 0x65 && str(e, i, 4) === 'esds') { at = i + 8; break; }
  if (at < 0) return undefined;
  let o = at;
  const descriptor = (): { tag: number; len: number } | undefined => {
    if (o >= e.length) return undefined;
    const tag = e[o++];
    let len = 0;
    for (let i = 0; i < 4 && o < e.length; i++) { const x = e[o++]; len = (len << 7) | (x & 0x7f); if (!(x & 0x80)) break; }
    return { tag, len };
  };
  if (descriptor()?.tag !== 3) return undefined;
  const flags = e[o + 2];
  o += 3 + (flags & 0x80 ? 2 : 0) + (flags & 0x20 ? 2 : 0);
  if (flags & 0x40) o += 1 + e[o];
  if (descriptor()?.tag !== 4) return undefined;
  const oti = e[o];
  o += 13;
  if (oti === 0x6b || oti === 0x69) return { codec: 'mp3', codecString: 'mp4a.6B' };
  if (oti !== 0x40) return { codec: `mp4a.${oti.toString(16)}`, codecString: `mp4a.${oti.toString(16)}` };
  const info = descriptor();
  let aot = info?.tag === 5 && o < e.length ? e[o] >> 3 : 2;
  if (aot === 31) aot = 32 + (((e[o] & 7) << 3) | (e[o + 1] >> 5));
  return { codec: 'aac', codecString: `mp4a.40.${aot}` };
}

const MP4_AUDIO: Record<string, AudioTrack> = {
  'ac-3': { codec: 'ac3', codecString: 'ac-3' }, 'ec-3': { codec: 'eac3', codecString: 'ec-3' }, Opus: { codec: 'opus', codecString: 'opus' },
  fLaC: { codec: 'flac', codecString: 'flac' }, alac: { codec: 'alac', codecString: 'alac' }, '.mp3': { codec: 'mp3', codecString: 'mp4a.6B' },
  sowt: { codec: 'pcm' }, twos: { codec: 'pcm' }, lpcm: { codec: 'pcm' }, in24: { codec: 'pcm' }, enca: { codec: 'encrypted' },
  dtsc: { codec: 'dts', codecString: 'dtsc' }, dtsh: { codec: 'dts', codecString: 'dtsh' }, dtsl: { codec: 'dts', codecString: 'dtsl' },
};

function parseMoov(moov: Uint8Array): Probe {
  const out: Probe = { container: 'mp4', hdr: 'unknown' };
  const movie = timing(child(moov, 'mvhd'));
  if (movie?.scale && movie.duration) out.durationSec = round3(movie.duration / movie.scale);
  else if (movie?.scale) {
    // Fragmented file: the overall length, when written, is in mvex/mehd.
    const mehd = child(child(moov, 'mvex'), 'mehd');
    if (mehd && mehd.length >= 8) {
      const d = mehd[0] === 1 && mehd.length >= 12 ? u64(mehd, 4) : u32(mehd, 4);
      if (d) out.durationSec = round3(d / movie.scale);
    }
  }
  for (const t of boxes(moov)) {
    if (t.type !== 'trak') continue;
    const mdia = child(t.body, 'mdia');
    const hdlr = child(mdia, 'hdlr');
    const kind = hdlr && hdlr.length >= 12 ? str(hdlr, 8, 4) : '';
    if (kind !== 'vide' && kind !== 'soun') continue;
    const stbl = child(child(mdia, 'minf'), 'stbl');
    const stsd = child(stbl, 'stsd');
    const entry = stsd && stsd.length > 8 ? boxes(stsd.subarray(8))[0] : undefined;
    if (!entry) continue;
    if (kind === 'soun') {
      out.audio ??= MP4_AUDIO[entry.type] ?? (entry.type === 'mp4a' ? esds(entry.body) ?? { codec: 'unknown' } : { codec: entry.type.trim(), codecString: entry.type.trim() });
      continue;
    }
    if (out.video) continue;
    out.video = visualEntry(entry.type, entry.body);
    const media = timing(child(mdia, 'mdhd'));
    const stts = child(stbl, 'stts');
    if (media?.scale && stts && stts.length >= 8) {
      let samples = 0; let ticks = 0;
      const n = Math.min(u32(stts, 4), Math.floor((stts.length - 8) / 8));
      for (let i = 0; i < n; i++) { const c = u32(stts, 8 + i * 8); samples += c; ticks += c * u32(stts, 12 + i * 8); }
      if (samples > 1 && ticks > 0) out.video.fps = round3((samples * media.scale) / ticks);
    }
  }
  return out;
}

async function probeMp4(read: ReadAt, size: number): Promise<Probe> {
  let o = 0;
  // Walk the top-level boxes by their headers only: 'moov' is often after the media data.
  for (let i = 0; i < 1000 && o + 8 <= size; i++) {
    const h = await read(o, 16);
    if (h.length < 8) break;
    let len = u32(h, 0);
    let head = 8;
    if (len === 1 && h.length >= 16) { len = u64(h, 8); head = 16; }
    else if (len === 0) len = size - o;
    if (len < head) break;
    if (str(h, 4, 4) === 'moov') {
      if (len > MAX_HEADER_BYTES || o + len > size) break;
      return parseMoov(await read(o + head, len - head));
    }
    o += len;
  }
  return { container: 'mp4', hdr: 'unknown' };
}

// ---- Matroska / WebM ----------------------------------------------------------------------------------------------------

interface Element { id: number; start: number; size: number; next: number }

/** One EBML element header at `o`. size -1 = "unknown size". */
function element(b: Uint8Array, o: number): Element | undefined {
  const vint = (at: number, keepMarker: boolean): { value: number; len: number; unknown: boolean } | undefined => {
    const first = b[at];
    if (!first) return undefined;
    const len = Math.clz32(first) - 23;
    if (at + len > b.length) return undefined;
    let value = keepMarker ? first : first & (0xff >> len);
    let ones = value === 0xff >> len;
    for (let i = 1; i < len; i++) { value = value * 256 + b[at + i]; ones &&= b[at + i] === 0xff; }
    return { value, len, unknown: !keepMarker && ones };
  };
  const id = vint(o, true);
  if (!id || id.len > 4) return undefined;
  const size = vint(o + id.len, false);
  if (!size) return undefined;
  const start = o + id.len + size.len;
  return { id: id.value, start, size: size.unknown ? -1 : size.value, next: size.unknown ? -1 : start + size.value };
}

function elements(b: Uint8Array): { id: number; body: Uint8Array }[] {
  const out: { id: number; body: Uint8Array }[] = [];
  for (let o = 0; o < b.length;) {
    const e = element(b, o);
    if (!e || e.size < 0 || e.next > b.length) break;
    out.push({ id: e.id, body: b.subarray(e.start, e.next) });
    o = e.next;
  }
  return out;
}
const uint = (b: Uint8Array): number => b.reduce((n, x) => n * 256 + x, 0);
const float = (b: Uint8Array): number => (b.length === 4 ? view(b).getFloat32(0) : b.length === 8 ? view(b).getFloat64(0) : NaN);

const MKV = { header: 0x1a45dfa3, segment: 0x18538067, seekHead: 0x114d9b74, info: 0x1549a966, tracks: 0x1654ae6b, cluster: 0x1f43b675 };
const MKV_CODECS: Record<string, string> = {
  'V_MPEG4/ISO/AVC': 'h264', 'V_MPEGH/ISO/HEVC': 'hevc', V_AV1: 'av1', V_VP9: 'vp9', V_VP8: 'vp8', 'V_MPEG4/ISO/ASP': 'mpeg4', V_MPEG2: 'mpeg2', V_PRORES: 'prores',
  A_OPUS: 'opus', A_VORBIS: 'vorbis', A_FLAC: 'flac', 'A_MPEG/L3': 'mp3', A_AC3: 'ac3', A_EAC3: 'eac3', A_DTS: 'dts', A_TRUEHD: 'truehd', A_AAC: 'aac',
};
const AUDIO_STRINGS: Record<string, string> = { aac: 'mp4a.40.2', opus: 'opus', vorbis: 'vorbis', flac: 'flac', mp3: 'mp4a.6B', ac3: 'ac-3', eac3: 'ec-3', dts: 'dtsc', truehd: 'mlpa' };

function mkvTracks(tracks: Uint8Array, out: Probe): void {
  for (const t of elements(tracks)) {
    if (t.id !== 0xae) continue;
    const f = elements(t.body);
    const get = (id: number): Uint8Array | undefined => f.find((x) => x.id === id)?.body;
    const type = uint(get(0x83) ?? new Uint8Array());
    const id = td.decode(get(0x86) ?? new Uint8Array()).replace(/\0+$/, '');
    const codec = MKV_CODECS[id] ?? MKV_CODECS[id.split('/')[0]] ?? (id.startsWith('A_PCM') ? 'pcm' : id.startsWith('A_AAC') ? 'aac' : id.startsWith('A_DTS') ? 'dts' : id || 'unknown');
    const priv = get(0x63a2);
    if (type === 2) {
      out.audio ??= { codec, ...(AUDIO_STRINGS[codec] ? { codecString: AUDIO_STRINGS[codec] } : {}) };
    } else if (type === 1 && !out.video) {
      const v: VideoTrack = { codec };
      const frame = uint(get(0x23e383) ?? new Uint8Array());
      if (frame) v.fps = round3(1e9 / frame);
      const video = elements(get(0xe0) ?? new Uint8Array());
      const vget = (vid: number): Uint8Array | undefined => video.find((x) => x.id === vid)?.body;
      const w = vget(0xb0); const h = vget(0xba);
      if (w) v.width = uint(w);
      if (h) v.height = uint(h);
      if (priv && codec === 'h264') avcConfig(priv, v);
      else if (priv && codec === 'hevc') hevcConfig(priv, v);
      else if (priv && codec === 'av1') av1Config(priv, v);
      else if (codec === 'vp9') {
        // CodecPrivate, when present, is a list of (id, length, value): 1 profile, 2 level, 3 bit depth.
        const feat = new Map<number, number>();
        for (let o = 0; priv && o + 3 <= priv.length; o += 2 + priv[o + 1]) feat.set(priv[o], priv[o + 2]);
        const depth = feat.get(3);
        if (depth) v.bitDepth = depth;
        v.codecString = feat.has(1) && feat.has(2) && depth ? vp9String(feat.get(1)!, feat.get(2)!, depth) : 'vp9';
      }
      const colour = elements(vget(0x55b0) ?? new Uint8Array());
      const cget = (cid: number): number | undefined => { const x = colour.find((c) => c.id === cid)?.body; return x ? uint(x) : undefined; };
      const bits = cget(0x55b2); const transfer = cget(0x55ba);
      if (bits) v.bitDepth ??= bits;
      if (transfer !== undefined) v.transfer = transfer;
      v.codecString ??= codec === 'vp8' ? 'vp8' : codec === 'h264' ? 'avc1' : codec === 'hevc' ? 'hvc1' : codec === 'av1' ? 'av01' : codec === 'mpeg4' ? 'mp4v.20.9' : codec;
      out.video = v;
    }
  }
}

async function probeMkv(read: ReadAt, size: number): Promise<Probe> {
  const out: Probe = { container: 'mkv', hdr: 'unknown' };
  const at = async (o: number): Promise<Element | undefined> => element(await read(o, 16), 0);
  const body = async (o: number, e: Element): Promise<Uint8Array | undefined> => (e.size >= 0 && e.size <= MAX_HEADER_BYTES ? read(o + e.start, e.size) : undefined);
  const head = await at(0);
  if (!head || head.id !== MKV.header || head.size < 0) return out;
  const doc = elements((await body(0, head)) ?? new Uint8Array()).find((x) => x.id === 0x4282)?.body;
  if (doc && td.decode(doc).startsWith('webm')) out.container = 'webm';
  const segAt = head.next;
  const segment = await at(segAt);
  if (!segment || segment.id !== MKV.segment) return out;
  const base = segAt + segment.start;
  const found = new Set<number>();
  const seek = new Map<number, number>();

  const take = async (o: number, e: Element): Promise<void> => {
    if (e.id !== MKV.info && e.id !== MKV.tracks && e.id !== MKV.seekHead) return;
    const b = await body(o, e);
    if (!b) return;
    if (e.id === MKV.info) {
      const f = elements(b);
      const scale = uint(f.find((x) => x.id === 0x2ad7b1)?.body ?? new Uint8Array()) || 1_000_000;
      const d = float(f.find((x) => x.id === 0x4489)?.body ?? new Uint8Array());
      if (d > 0) out.durationSec = round3((d * scale) / 1e9);
    } else if (e.id === MKV.tracks) mkvTracks(b, out);
    else {
      for (const s of elements(b)) {
        const f = elements(s.body);
        const id = f.find((x) => x.id === 0x53ab)?.body;
        const pos = f.find((x) => x.id === 0x53ac)?.body;
        if (id && pos) seek.set(uint(id), uint(pos));
      }
    }
    found.add(e.id);
  };

  for (let o = base, i = 0; i < 64 && o < size; i++) {
    const e = await at(o);
    if (!e || e.id === MKV.cluster || e.size < 0) break;
    await take(o, e);
    if (found.has(MKV.info) && found.has(MKV.tracks)) break;
    o += e.next;
  }
  for (const id of [MKV.info, MKV.tracks]) {
    const pos = seek.get(id);
    if (found.has(id) || pos === undefined) continue;
    const e = await at(base + pos);
    if (e && e.id === id) await take(base + pos, e);
  }
  return out;
}

// ---- audio-only files ---------------------------------------------------------------------------------------------------

async function probeWav(read: ReadAt, size: number): Promise<Probe> {
  const out: Probe = { container: 'wav', hdr: 'unknown' };
  let rate = 0;
  for (let o = 12, i = 0; i < 64 && o + 8 <= size; i++) {
    const h = await read(o, 32);
    if (h.length < 8) break;
    const id = str(h, 0, 4);
    const len = view(h).getUint32(4, true);
    if (id === 'fmt ' && h.length >= 24) {
      const tag = view(h).getUint16(8, true);
      rate = view(h).getUint32(16, true);
      out.audio = { codec: tag === 1 || tag === 3 || tag === 0xfffe ? 'pcm' : `wav-format-${tag}` };
    } else if (id === 'data') {
      if (rate && len && len !== 0xffffffff) out.durationSec = round3(Math.min(len, size - o - 8) / rate);
      break;
    }
    o += 8 + len + (len & 1);
  }
  return out;
}

async function probeFlac(read: ReadAt, at: number): Promise<Probe> {
  const out: Probe = { container: 'flac', audio: { codec: 'flac', codecString: 'flac' }, hdr: 'unknown' };
  const b = await read(at, 42); // 'fLaC', block header, STREAMINFO
  if (b.length >= 26 && (b[4] & 0x7f) === 0) {
    const rate = (b[18] << 12) | (b[19] << 4) | (b[20] >> 4);
    const samples = (b[21] & 0x0f) * 0x1_0000_0000 + u32(b, 22);
    if (rate && samples) out.durationSec = round3(samples / rate);
  }
  return out;
}

const MPEG1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

async function probeMp3(read: ReadAt, at: number): Promise<Probe> {
  const out: Probe = { container: 'mp3', hdr: 'unknown' };
  const b = await read(at, 4096);
  for (let o = 0; o + 4 <= b.length; o++) {
    if (b[o] !== 0xff || (b[o + 1] & 0xe0) !== 0xe0) continue;
    const version = (b[o + 1] >> 3) & 3; const layer = (b[o + 1] >> 1) & 3;
    const bitrate = b[o + 2] >> 4; const rateIdx = (b[o + 2] >> 2) & 3;
    if (version === 1 || layer !== 1 || bitrate === 0 || bitrate === 15 || rateIdx === 3) continue;
    const v1 = version === 3;
    if (!(v1 ? MPEG1_L3 : MPEG2_L3)[bitrate]) continue;
    const rate = [44100, 48000, 32000][rateIdx] / (v1 ? 1 : version === 2 ? 2 : 4);
    out.audio = { codec: 'mp3', codecString: 'mp4a.6B' };
    // Length only from a Xing / Info frame count: estimating it from the bitrate is wrong for variable-bitrate files.
    const mono = b[o + 3] >> 6 === 3;
    const x = o + 4 + (v1 ? (mono ? 17 : 32) : mono ? 9 : 17);
    if (x + 12 <= b.length && (str(b, x, 4) === 'Xing' || str(b, x, 4) === 'Info') && u32(b, x + 4) & 1) {
      out.durationSec = round3((u32(b, x + 8) * (v1 ? 1152 : 576)) / rate);
    }
    break;
  }
  return out;
}

async function probeOgg(read: ReadAt, size: number): Promise<Probe> {
  const out: Probe = { container: 'ogg', hdr: 'unknown' };
  const b = await read(0, 512);
  if (b.length < 28) return out;
  const p = 27 + b[26];
  let rate = 0; let skip = 0;
  if (str(b, p, 8) === 'OpusHead') { out.audio = { codec: 'opus', codecString: 'opus' }; rate = 48000; skip = b[p + 10] | (b[p + 11] << 8); }
  else if (str(b, p + 1, 6) === 'vorbis') { out.audio = { codec: 'vorbis', codecString: 'vorbis' }; rate = view(b).getUint32(p + 12, true); }
  if (!rate) return out;
  const tailAt = Math.max(0, size - 65536);
  const tail = await read(tailAt, size - tailAt);
  for (let o = tail.length - 14; o >= 0; o--) {
    if (tail[o] !== 0x4f || str(tail, o, 4) !== 'OggS') continue;
    const granule = view(tail).getUint32(o + 6, true) + view(tail).getUint32(o + 10, true) * 0x1_0000_0000;
    if (granule > skip && granule < 2 ** 52) out.durationSec = round3((granule - skip) / rate);
    break;
  }
  return out;
}

// ---- entry --------------------------------------------------------------------------------------------------------------

/** Never throws: a damaged or unrecognised file gives container 'unknown' and no fields. */
export async function probeMedia(read: ReadAt, size: number): Promise<Probe> {
  const none: Probe = { container: 'unknown', hdr: 'unknown' };
  try {
    const h = await read(0, 12);
    if (h.length < 12) return none;
    let out: Probe;
    if (u32(h, 0) === MKV.header) out = await probeMkv(read, size);
    else if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(str(h, 4, 4))) out = await probeMp4(read, size);
    else if (str(h, 0, 4) === 'RIFF' && str(h, 8, 4) === 'WAVE') out = await probeWav(read, size);
    else if (str(h, 0, 4) === 'fLaC') out = await probeFlac(read, 0);
    else if (str(h, 0, 4) === 'OggS') out = await probeOgg(read, size);
    else {
      // MP3, usually behind an ID3v2 tag (which can also sit in front of FLAC).
      const at = str(h, 0, 3) === 'ID3' ? 10 + ((h[6] & 0x7f) << 21 | (h[7] & 0x7f) << 14 | (h[8] & 0x7f) << 7 | (h[9] & 0x7f)) + (h[5] & 0x10 ? 10 : 0) : 0;
      out = str(await read(at, 4), 0, 4) === 'fLaC' ? await probeFlac(read, at) : await probeMp3(read, at);
      if (!out.audio) return none;
    }
    out.hdr = hdrOf(out.video);
    return out;
  } catch {
    return none;
  }
}
