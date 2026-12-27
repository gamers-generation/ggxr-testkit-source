// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { fmtSize, FREE_SPACE_MARGIN, limitText, ownItem, readmeText, refuseReason, WINDOWS_LIMITS } from './mymedia';
import { checkPlayable, describeProbe, type DecodeEnv } from './playability';
import { alignToHost, isMissing, missingMessage, readSyncList, SYNC_LIST_PARAM, withSyncList } from './sync-list';
import type { Probe } from './probe';
import type { MediaItem } from '../types';

const MB = 1024 * 1024;

describe('limits', () => {
  it('are 500 MB per file and 4 GB in total on Windows, and the errors say so', () => {
    expect(limitText(WINDOWS_LIMITS)).toBe('Up to 500 MB per file and 4 GB in My media in total.');
    const roomy = 100 * 1024 * MB;
    expect(refuseReason('a.mp4', 500 * MB, 0, roomy, WINDOWS_LIMITS)).toBeNull();
    expect(refuseReason('a.mp4', 501 * MB, 0, roomy, WINDOWS_LIMITS)).toContain('limit is 500 MB per file');
    expect(refuseReason('a.mp4', 100 * MB, 4000 * MB, roomy, WINDOWS_LIMITS)).toContain('limit is 4 GB in total');
    expect(refuseReason('a.mp4', 100 * MB, 0, 100 * MB + FREE_SPACE_MARGIN - 1, WINDOWS_LIMITS)).toContain('not enough free space');
    expect(refuseReason('a.avi', 1, 0, roomy, WINDOWS_LIMITS)).toContain('not a supported format');
    expect(fmtSize(1.5 * MB)).toBe('1.5 MB');
  });

  it('are in the README.txt with the formats, HDR advice and the rights note', () => {
    const t = readmeText('X:\\data\\my-media', WINDOWS_LIMITS);
    for (const part of ['X:\\data\\my-media', 'mkv', '500 MB', '4 GB', '10-bit HEVC or AV1', 'right to use']) expect(t).toContain(part);
    expect(t).not.toMatch(/\blocal\b/i);
  });
});

describe('item shape', () => {
  const probe: Probe = { container: 'mp4', hdr: 'pq', durationSec: 3, video: { codec: 'hevc', width: 3840, height: 2160, fps: 24, bitDepth: 10 } };
  it('takes HDR from the probe, never assumes it', () => {
    const hdr = ownItem({ id: 'own:1', name: 'a.b.mp4', file: 'video/a.b.mp4', bytes: 9, probe });
    expect(hdr).toMatchObject({ title: 'a.b', kind: 'video', tags: ['own'], durationSec: 3 });
    expect(hdr.variants[0]).toMatchObject({ hdr: true, codec: 'hevc', fps: 24, bitDepth: 10 });
    const none = ownItem({ id: 'own:2', name: 'b.mp4', file: 'video/b.mp4', bytes: 9 });
    expect(none.variants[0]).toMatchObject({ hdr: false, hdrUnknown: true, codec: 'unknown' });
  });
  it('lists an MP4 that only holds sound as music', () => {
    const it2 = ownItem({ id: 'own:3', name: 'c.mp4', file: 'video/c.mp4', bytes: 9, probe: { container: 'mp4', hdr: 'unknown', audio: { codec: 'aac' } } });
    expect(it2).toMatchObject({ kind: 'audio', tags: ['own', 'music'] });
  });
});

describe('can this device play it', () => {
  const env = (ok: string[]): DecodeEnv => ({ canPlayType: (_k, t) => (ok.some((s) => t.includes(s)) ? 'probably' : '') });
  const video = (codec: string, codecString: string, audio?: { codec: string; codecString: string }): Probe =>
    ({ container: 'mp4', hdr: 'sdr', video: { codec, codecString }, ...(audio ? { audio } : {}) });

  it('yes, no, and picture-without-sound', async () => {
    const aac = { codec: 'aac', codecString: 'mp4a.40.2' };
    expect(await checkPlayable(video('h264', 'avc1.640028', aac), env(['avc1', 'mp4a']))).toMatchObject({ level: 'ok', text: 'Plays on this device.' });
    const no = await checkPlayable(video('hevc', 'hvc1.2.4.L153.B0'), env(['avc1']));
    expect(no.level).toBe('bad');
    expect(no.text).toContain("can't play it: HEVC");
    const silent = await checkPlayable(video('h264', 'avc1.640028', { codec: 'ac3', codecString: 'ac-3' }), env(['avc1']));
    expect(silent).toMatchObject({ video: 'yes', audio: 'no', level: 'warn' });
    expect(silent.text).toContain('AC-3 sound');
  });

  it("does not guess: no header information is \"can't tell\"", async () => {
    for (const p of [undefined, { container: 'unknown', hdr: 'unknown' } as Probe, video('h264', 'avc1')]) {
      expect((await checkPlayable(p, env(['avc1']))).text).toContain("Can't tell");
    }
    expect(describeProbe(undefined, 'video')).toBe('codec unknown size unknown, fps unknown, bit depth unknown, HDR unknown, length unknown');
  });
});

describe('LAN sync with My media', () => {
  const item = (id: string, title: string, own = false): MediaItem =>
    ({ id, title, kind: 'video', purpose: '', tags: own ? ['own'] : ['mv'], loop: false, variants: [{ file: `ggxr-media://x/${id}`, codec: '', mime: '', hdr: false, bytes: 1 }], licenseId: own ? 'own' : 'cc' });
  const host = [item('pack-1', 'Open film'), item('own:aaa', 'Holiday', true), item('own:bbb', 'Gone', true)];

  it('sends own files by title only, and only when the list has some', () => {
    expect(withSyncList('movie-player', { filter: 'mv' }, host)).toEqual({ filter: 'mv' });
    expect(withSyncList('solid-color', {}, host)).toEqual({});
    const params = withSyncList('movie-player', { filter: 'all' }, host);
    expect(params[SYNC_LIST_PARAM]).toEqual([{ id: 'pack-1', title: 'Open film' }, { title: 'Holiday', own: true }, { title: 'Gone', own: true }]);
    expect(JSON.stringify(params)).not.toContain('ggxr-media');
  });

  it('lines a device up by title and marks what it lacks, naming it', () => {
    const list = readSyncList(withSyncList('movie-player', { filter: 'own' }, host))!;
    const peer = [item('own:zzz', 'holiday', true)];
    const aligned = alignToHost(peer, list, 'video');
    expect(aligned.map((i) => [i.title, isMissing(i)])).toEqual([['holiday', false], ['Gone', true]]);
    expect(missingMessage('Gone')).toContain('no copy of "Gone"');
    expect(readSyncList({ [SYNC_LIST_PARAM]: 'nonsense' })).toBeNull();
  });
});
