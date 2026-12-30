// SPDX-License-Identifier: GPL-3.0-only
// "My media": the user's own videos and music. Shared by the desktop main process, the Android page and both UIs:
// accepted formats, size limits, the item shape the players list, and the wording. Pure.
// Privacy: these files are only ever read on this device. Nothing but their titles leaves it (see sync-list.ts).
import type { MediaItem, MediaKind } from '../types';
import type { Probe } from './probe';

export const OWN_EXTENSIONS: Record<string, { kind: MediaKind; mime: string; codec: string }> = {
  '.mp4': { kind: 'video', mime: 'video/mp4', codec: 'unknown' },
  '.mkv': { kind: 'video', mime: 'video/x-matroska', codec: 'unknown' },
  '.webm': { kind: 'video', mime: 'video/webm', codec: 'unknown' },
  '.mov': { kind: 'video', mime: 'video/quicktime', codec: 'unknown' },
  '.m4a': { kind: 'audio', mime: 'audio/mp4', codec: 'aac' },
  '.mp3': { kind: 'audio', mime: 'audio/mpeg', codec: 'mp3' },
  '.wav': { kind: 'audio', mime: 'audio/wav', codec: 'pcm' },
  '.flac': { kind: 'audio', mime: 'audio/flac', codec: 'flac' },
  '.opus': { kind: 'audio', mime: 'audio/ogg; codecs="opus"', codec: 'opus' },
};

export const extensionOf = (name: string): string => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i).toLowerCase() : ''; };
export const titleOf = (name: string): string => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(0, i) : name; };

export const MY_MEDIA = 'My media';
export const MY_MEDIA_DIR = 'my-media';
export const MY_MEDIA_SUBDIRS: Record<'video' | 'audio', string> = { video: 'video', audio: 'music' };

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** Limits for files the app copies into My media. "Add a media folder" (Windows) reads in place and has none. */
export interface Limits { perFile: number; total: number }
export const WINDOWS_LIMITS: Limits = { perFile: 500 * MB, total: 4 * GB };
/** The Android plugin enforces its own copy of these (MyMediaStore.kt; a test keeps the two equal). */
export const ANDROID_LIMITS: Limits = { perFile: 200 * MB, total: 1 * GB };
/** Free space that must remain on the disk after a copy. */
export const FREE_SPACE_MARGIN = 100 * MB;

export function fmtSize(n: number): string {
  if (n >= GB) return `${+(n / GB).toFixed(2)} GB`;
  if (n >= MB) return `${+(n / MB).toFixed(1)} MB`;
  return `${Math.ceil(n / 1024)} KB`;
}
export const limitText = (l: Limits): string => `Up to ${fmtSize(l.perFile)} per file and ${fmtSize(l.total)} in ${MY_MEDIA} in total.`;

/** Why a file of `bytes` can't be copied in, or null. `used` = bytes already in My media, `free` = free disk space. */
export function refuseReason(name: string, bytes: number, used: number, free: number, limits: Limits): string | null {
  if (!OWN_EXTENSIONS[extensionOf(name)]) return `${name}: not a supported format (${SUPPORTED}).`;
  if (bytes > limits.perFile) return `${name} is ${fmtSize(bytes)}. The limit is ${fmtSize(limits.perFile)} per file.`;
  if (used + bytes > limits.total) return `${name} does not fit: ${MY_MEDIA} holds ${fmtSize(used)} and the limit is ${fmtSize(limits.total)} in total.`;
  if (bytes + FREE_SPACE_MARGIN > free) return `${name}: not enough free space (${fmtSize(free)} free, ${fmtSize(bytes)} needed plus ${fmtSize(FREE_SPACE_MARGIN)} spare).`;
  return null;
}

export const SUPPORTED = Object.keys(OWN_EXTENSIONS).map((e) => e.slice(1)).join(', ');
export const HDR_ADVICE = 'For HDR use 10-bit HEVC or AV1 with the PQ transfer. SDR H.264 plays everywhere.';
export const RIGHTS_NOTE = 'Only add files you have the right to use.';
export const PRIVACY_NOTE = `${MY_MEDIA} files stay on this device and are never uploaded. LAN sync sends only their titles, so each device needs its own copy.`;

export function readmeText(where: string, limits: Limits): string {
  return [
    `HPDL: ${MY_MEDIA}`,
    '',
    `This folder: ${where}`,
    'Put videos in video\\ and music in music\\, then press Rescan in the app (Media > My media).',
    '"Add files" in the app copies files here for you.',
    '',
    `Formats: ${SUPPORTED}. Files are played as they are, not converted. The app tells you when this device cannot play one.`,
    `Limits for "Add files": ${limitText(limits)} "Add a media folder" reads files where they are, with no limit.`,
    HDR_ADVICE,
    PRIVACY_NOTE,
    RIGHTS_NOTE,
    '',
  ].join('\r\n');
}

export interface OwnFile { id: string; /** File name with extension. */ name: string; /** URL or folder-relative path. */ file: string; bytes: number; probe?: Probe }

/** The media item for one of the user's files. Music is tagged 'music' so the Music player lists it. */
export function ownItem(f: OwnFile): MediaItem {
  const info = OWN_EXTENSIONS[extensionOf(f.name)];
  const p = f.probe;
  const kind: MediaKind = p?.video ? 'video' : p?.audio ? 'audio' : info.kind;
  const v = kind === 'video' ? p?.video : undefined;
  const codec = v?.codec ?? p?.audio?.codec ?? info.codec;
  return {
    id: f.id, title: titleOf(f.name), kind, purpose: 'own',
    tags: kind === 'audio' ? ['own', 'music'] : ['own'],
    loop: false,
    ...(p?.durationSec ? { durationSec: p.durationSec } : {}),
    variants: [{
      file: f.file, codec, mime: info.mime, bytes: f.bytes,
      hdr: kind === 'video' && (p?.hdr === 'pq' || p?.hdr === 'hlg'),
      ...(kind === 'video' && (!p || p.hdr === 'unknown') ? { hdrUnknown: true } : {}),
      ...(v?.width && v.height ? { width: v.width, height: v.height } : {}),
      ...(v?.fps ? { fps: v.fps } : {}),
      ...(v?.bitDepth ? { bitDepth: v.bitDepth } : {}),
    }],
    licenseId: 'own',
  };
}

// ---- the "My media" section (core/ui/mymedia.ts) and its two back ends (desktop IPC, Android plugin) ----
export interface MyMediaEntry { id: string; title: string; kind: MediaKind; bytes: number; probe?: Probe }
export interface MyMediaState {
  /** Where the files are, when the user can get there (Windows). Null on Android: app storage is not browsable. */
  dir: string | null;
  usedBytes: number;
  limits: Limits;
  entries: MyMediaEntry[];
}
/** What Rescan found, in words: without this an unchanged list looks as if the button did nothing. */
export function rescanText(before: readonly Pick<MyMediaEntry, 'id'>[], after: readonly Pick<MyMediaEntry, 'id'>[]): string {
  const had = new Set(before.map((e) => e.id));
  const has = new Set(after.map((e) => e.id));
  const added = after.filter((e) => !had.has(e.id)).length;
  const gone = before.filter((e) => !has.has(e.id)).length;
  const files = (n: number): string => `${n} file${n === 1 ? '' : 's'}`;
  const what = [added ? `${files(added)} added` : '', gone ? `${files(gone)} no longer there` : ''].filter(Boolean).join(', ');
  return `Rescan done: ${what || 'nothing new'}. ${files(after.length)} in ${MY_MEDIA}.`;
}
export interface CopyProgress { name: string; done: number; total: number; index: number; count: number }
export interface AddResult { added: string[]; errors: string[]; cancelled: boolean }
export interface MyMediaApi {
  myMediaState(): Promise<MyMediaState>;
  myMediaRescan(): Promise<MyMediaState>;
  myMediaAdd(): Promise<AddResult>;
  myMediaCancel(): void;
  /** Windows only. */
  myMediaOpenFolder?(): void;
  /** Asks first, then deletes the file. False = kept. */
  myMediaRemove(id: string): Promise<boolean>;
  onMyMediaProgress(cb: (p: CopyProgress) => void): () => void;
}
