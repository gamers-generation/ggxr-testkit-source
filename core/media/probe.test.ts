// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { probeMedia, type Probe } from './probe';
import { avcC, cat, hvcC, hvcCWithSps, mkv, mp4, reader, u32 } from './fixtures';

const probe = (b: Uint8Array): Promise<Probe> => probeMedia(reader(b), b.length);
const le32 = (n: number): number[] => u32(n).reverse();

describe('MP4 / MOV headers', () => {
  it('reads H.264: codec string, size, fps, length, 8-bit so SDR', async () => {
    const p = await probe(mp4({ video: { type: 'avc1', config: avcC(100, 40), width: 1920, height: 1080, fps: 60 }, audio: { type: 'ac-3' }, seconds: 12 }));
    expect(p).toMatchObject({ container: 'mp4', durationSec: 12, hdr: 'sdr' });
    expect(p.video).toMatchObject({ codec: 'h264', codecString: 'avc1.640028', width: 1920, height: 1080, fps: 60, bitDepth: 8 });
    expect(p.audio).toEqual({ codec: 'ac3', codecString: 'ac-3' });
  });

  it('reads 10-bit HEVC with PQ, and with moov after the media data', async () => {
    const p = await probe(mp4({ video: { type: 'hvc1', config: hvcC(2, 153, 10), width: 3840, height: 2160, transfer: 16 }, moovLast: true }));
    expect(p.hdr).toBe('pq');
    expect(p.video).toMatchObject({ codec: 'hevc', codecString: 'hvc1.2.4.L153.B0', bitDepth: 10, transfer: 16 });
  });

  it('tells HLG, SDR and "does not say" apart', async () => {
    const hevc = (transfer?: number, depth = 10) => probe(mp4({ video: { type: 'hvc1', config: hvcC(2, 120, depth), width: 16, height: 16, ...(transfer === undefined ? {} : { transfer }) } }));
    expect((await hevc(18)).hdr).toBe('hlg');
    expect((await hevc(1)).hdr).toBe('sdr');
    expect((await hevc(undefined)).hdr).toBe('unknown'); // 10-bit without colour information: not guessed
    expect((await hevc(2)).hdr).toBe('unknown');
    expect((await hevc(undefined, 8)).hdr).toBe('sdr');
  });

  it('reads PQ from the HEVC sequence parameter set when the container says nothing; the container wins', async () => {
    const file = (config: Uint8Array, transfer?: number) => probe(mp4({ video: { type: 'hvc1', config, width: 320, height: 180, ...(transfer === undefined ? {} : { transfer }) } }));
    expect((await file(hvcCWithSps(16))).hdr).toBe('pq');
    expect((await file(hvcCWithSps(18))).hdr).toBe('hlg');
    expect((await file(hvcCWithSps(1))).hdr).toBe('sdr');
    expect((await file(hvcCWithSps(16), 1)).hdr).toBe('sdr');
  });

  it('leaves out what is not there', async () => {
    const p = await probe(mp4({ video: { type: 'mp4v', width: 720, height: 576 } }));
    expect(p.video).toMatchObject({ codec: 'mpeg4' });
    expect(p.video?.bitDepth).toBeUndefined();
    expect(p.hdr).toBe('unknown');
  });
});

describe('Matroska / WebM headers', () => {
  it('reads codec, size, fps, length and PQ', async () => {
    const p = await probe(mkv({ codec: 'V_MPEGH/ISO/HEVC', transfer: 16, bits: 10, audio: 'A_DTS', ms: 7500, frameNs: 41708333 }));
    expect(p).toMatchObject({ container: 'mkv', durationSec: 7.5, hdr: 'pq' });
    expect(p.video).toMatchObject({ codec: 'hevc', width: 3840, height: 2160, fps: 23.976, bitDepth: 10 });
    expect(p.audio?.codec).toBe('dts');
  });

  it('says unknown for a WebM that carries no colour, depth or frame rate', async () => {
    const p = await probe(mkv({ doc: 'webm', codec: 'V_VP9', audio: 'A_OPUS' }));
    expect(p).toMatchObject({ container: 'webm', hdr: 'unknown', audio: { codec: 'opus' } });
    expect(p.video?.fps).toBeUndefined();
    expect(p.video?.bitDepth).toBeUndefined();
  });
});

describe('audio files', () => {
  it('WAV: codec and length', async () => {
    const fmt = cat('fmt ', le32(16), [1, 0, 2, 0], le32(48000), le32(192000), [4, 0, 16, 0]);
    const b = cat('RIFF', le32(36 + 19200), 'WAVE', fmt, 'data', le32(19200), new Uint8Array(19200));
    expect(await probe(b)).toMatchObject({ container: 'wav', durationSec: 0.1, audio: { codec: 'pcm' } });
  });

  it('FLAC: length from STREAMINFO', async () => {
    const info = new Uint8Array(34);
    info.set([48000 >> 12, (48000 >> 4) & 255, (48000 << 4) & 255, 0, 0, 0x17, 0x70, 0x00], 10); // 48 kHz, 1,536,000 samples
    const p = await probe(cat('fLaC', [0x80, 0, 0, 34], info));
    expect(p).toMatchObject({ container: 'flac', durationSec: 32, audio: { codec: 'flac' } });
  });

  it('MP3: length only from a Xing header', async () => {
    const frame = (extra: Uint8Array) => cat([0xff, 0xfb, 0x90, 0x00], new Uint8Array(32), extra, new Uint8Array(200));
    expect(await probe(frame(cat('Xing', u32(1), u32(1000))))).toMatchObject({ container: 'mp3', durationSec: 26.122 });
    const cbr = await probe(cat('ID3', [4, 0, 0, 0, 0, 0, 2], [0, 0], frame(new Uint8Array(0))));
    expect(cbr.audio?.codec).toBe('mp3');
    expect(cbr.durationSec).toBeUndefined();
  });

  it('Ogg Opus: length from the last page', async () => {
    const page = (granule: number, payload: Uint8Array) => cat('OggS', [0, 0], le32(granule), le32(0), new Uint8Array(12), [1, payload.length], payload);
    const head = cat('OpusHead', [1, 2, 0x38, 0x01], le32(48000), [0, 0, 0]);
    expect(await probe(cat(page(0, head), page(48000 * 3 + 312, new Uint8Array(8))))).toMatchObject({ container: 'ogg', durationSec: 3, audio: { codec: 'opus' } });
  });
});

describe('bad input', () => {
  it('never throws', async () => {
    for (const b of [new Uint8Array(0), cat('hello world, not media'), mp4({}).subarray(0, 30), mkv({ codec: 'V_VP9' }).subarray(0, 25), cat(u32(8), 'ftyp', u32(0xffffffff), 'moov')]) {
      const p = await probe(b);
      expect(p.hdr).toBe('unknown');
      expect(p.video).toBeUndefined();
    }
    expect((await probeMedia(async () => { throw new Error('io'); }, 100)).container).toBe('unknown');
  });
});
