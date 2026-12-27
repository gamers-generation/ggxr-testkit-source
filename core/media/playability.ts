// SPDX-License-Identifier: GPL-3.0-only
// Can this device decode what a file says it holds? Asks the browser engine (canPlayType, MediaSource.isTypeSupported,
// MediaCapabilities) with the probed codec string. It judges codecs, not whole files: a damaged file, or a container
// the player cannot open, only shows up when it is played. Unknown codec = "can't tell", never a guess.
import { HDR_ADVICE } from './mymedia';
import type { Probe } from './probe';

export interface DecodeEnv {
  canPlayType(kind: 'video' | 'audio', type: string): string;
  isTypeSupported?(type: string): boolean;
  decodes?(config: unknown): Promise<boolean>;
}
export type Verdict = 'yes' | 'no' | 'unknown';

const NAMES: Record<string, string> = {
  h264: 'H.264', hevc: 'HEVC', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', 'dolby-vision': 'Dolby Vision', mpeg4: 'MPEG-4 Part 2', mpeg2: 'MPEG-2', prores: 'ProRes',
  mjpeg: 'Motion JPEG', aac: 'AAC', mp3: 'MP3', opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC', pcm: 'PCM', alac: 'ALAC', ac3: 'AC-3', eac3: 'E-AC-3', dts: 'DTS', truehd: 'TrueHD',
  encrypted: 'encrypted (DRM)',
};
export const codecName = (c: string): string => NAMES[c] ?? c;

function typesFor(kind: 'video' | 'audio', codec: string, codecString: string | undefined): string[] {
  if (codec === 'pcm') return ['audio/wav'];
  if (codec === 'mp3') return ['audio/mpeg'];
  if (codec === 'flac' && kind === 'audio') return ['audio/flac'];
  if (!codecString) return [];
  const boxes = codec === 'vp8' || codec === 'vorbis' ? ['webm'] : codec === 'vp9' || codec === 'av1' || codec === 'opus' ? ['mp4', 'webm'] : ['mp4'];
  if (codec === 'vorbis') return [`audio/ogg; codecs="${codecString}"`, `audio/webm; codecs="${codecString}"`];
  return boxes.map((b) => `${kind}/${b}; codecs="${codecString}"`);
}

async function judge(kind: 'video' | 'audio', codec: string, codecString: string | undefined, probe: Probe, env: DecodeEnv): Promise<Verdict> {
  if (codec === 'unknown') return 'unknown';
  if (codec === 'encrypted') return 'no';
  // A codec string without its profile and level ('avc1' from an MKV without codec data) cannot be asked about.
  if (codecString && ['avc1', 'hvc1', 'av01'].includes(codecString)) return 'unknown';
  const types = typesFor(kind, codec, codecString);
  if (types.length === 0) return 'no';
  for (const type of types) {
    if (env.canPlayType(kind, type) !== '') return 'yes';
    if (env.isTypeSupported?.(type)) return 'yes';
    if (env.decodes && kind === 'video') {
      const v = probe.video!;
      try {
        if (await env.decodes({ type: 'file', video: { contentType: type, width: v.width ?? 1920, height: v.height ?? 1080, bitrate: 10_000_000, framerate: v.fps ?? 30 } })) return 'yes';
      } catch { /* the engine rejects the question */ }
    }
  }
  return 'no';
}

export interface Playability { video?: Verdict; audio?: Verdict; /** The line to show. */ text: string; level: 'ok' | 'warn' | 'bad' }

export async function checkPlayable(probe: Probe | undefined, env: DecodeEnv): Promise<Playability> {
  const p = probe;
  const video = p?.video ? await judge('video', p.video.codec, p.video.codecString, p, env) : undefined;
  const audio = p?.audio ? await judge('audio', p.audio.codec, p.audio.codecString, p, env) : undefined;
  if (video === 'no') return { video, audio, level: 'bad', text: `This device can't play it: ${codecName(p!.video!.codec)} video. The app does not convert files. ${HDR_ADVICE}` };
  if (audio === 'no') {
    return { video, audio, level: video ? 'warn' : 'bad', text: video
      ? `The picture plays, but this device can't play its ${codecName(p!.audio!.codec)} sound.`
      : `This device can't play it: ${codecName(p!.audio!.codec)} audio. The app does not convert files.` };
  }
  if ((!video && !audio) || video === 'unknown' || audio === 'unknown') return { video, audio, level: 'warn', text: "Can't tell from the file whether this device plays it. Try it." };
  return { video, audio, level: 'ok', text: 'Plays on this device.' };
}

/** "HEVC 3840x2160, 59.94 fps, 10-bit, HDR (PQ), AAC, 2:05". Fields the file does not give are said to be unknown. */
export function describeProbe(p: Probe | undefined, kind: 'video' | 'audio' | 'image'): string {
  const mins = p?.durationSec ? `${Math.floor(p.durationSec / 60)}:${String(Math.floor(p.durationSec % 60)).padStart(2, '0')}` : 'length unknown';
  if (kind !== 'video') return [p?.audio ? codecName(p.audio.codec) : 'codec unknown', mins].join(', ');
  const v = p?.video;
  return [
    `${v ? codecName(v.codec) : 'codec unknown'} ${v?.width && v.height ? `${v.width}x${v.height}` : 'size unknown'}`,
    v?.fps ? `${v.fps} fps` : 'fps unknown',
    v?.bitDepth ? `${v.bitDepth}-bit` : 'bit depth unknown',
    !p || p.hdr === 'unknown' ? 'HDR unknown' : p.hdr === 'sdr' ? 'SDR' : `HDR (${p.hdr.toUpperCase()})`,
    ...(p?.audio ? [codecName(p.audio.codec)] : []),
    mins,
  ].join(', ');
}

/** The browser engine of this page. */
export function pageDecodeEnv(): DecodeEnv {
  const video = document.createElement('video');
  const audio = document.createElement('audio');
  const mc = navigator.mediaCapabilities;
  return {
    canPlayType: (kind, type) => (kind === 'video' ? video : audio).canPlayType(type),
    ...(typeof MediaSource !== 'undefined' ? { isTypeSupported: (type: string) => MediaSource.isTypeSupported(type) } : {}),
    ...(mc ? { decodes: async (config: unknown) => (await mc.decodingInfo(config as MediaDecodingConfiguration)).supported } : {}),
  };
}
