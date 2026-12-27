// SPDX-License-Identifier: GPL-3.0-only
// Fixture data for `npm run shot` panel captures (Shootout, Scorecard, LAN, camera profiles). Shot mode only.
import { WINDOWS_LIMITS, type MyMediaState } from '../core/media/mymedia';
import path from 'node:path';
import QRCode from 'qrcode';
import type { DeviceScorecard, ScoreEntry } from '../core/types';
import type { CameraProfile } from '../core/fov/types';
import { copyPlaylist, presetPlaylist } from '../core/ui/playlist';
import type { PackStatus } from '../core/types';
import type { DisplayDescriptor, GpuResult, LanStatus, LinkResult, ModeListResult, PackSettings, UpdateState } from './shared';

const at = (m: number): string => new Date(Date.UTC(2026, 10, 21, 9, m)).toISOString();
const entry = (id: string, m: number, kind: ScoreEntry['kind'], data: Record<string, unknown>, testId?: string): ScoreEntry => ({ id, at: at(m), kind, ...(testId ? { testId } : {}), data });

export function fixtureCards(): DeviceScorecard[] {
  return [
    {
      deviceKey: 'VIT0120|***4821', deviceName: 'VITURE Beast',
      identity: { makerName: 'VITURE', makerCode: 'VIT', model: 'Beast', productCode: 'VIT0120', serialMasked: '***4821', nativeMode: { width: 1920, height: 1080, hz: 120 } },
      claimed: { fovDeg: 58, nits: 4000, ppd: 49, hz: 120, notes: 'Spec sheet: 58 deg diagonal, 4000 nits peak, 120 Hz.' },
      entries: [
        entry('e1', 5, 'fov', { method: 'B', hDeg: 50.4, vDeg: 28.9, dDeg: 56.3, ppd: 38.1, screenPx: { w: 1920, h: 1080 }, residualDeg: 0.12, cameraProfile: 'Osmo Pocket 3 wide' }, 'fov-camera'),
        entry('e2', 12, 'spl', { db: 58.5, weighting: 'A', signal: 'pink -20 dBFS', distanceCm: 10, device: 'VITURE Beast', notes: '' }, 'spl-log'),
        entry('e3', 20, 'quick-check', { issues: 2, bad: 1, warn: 1, completed: true, measuredHz: 119.98, missed: 0 }),
        entry('e4', 31, 'nits', { peak: 1130, fullField: 410 }),
        entry('e5', 40, 'colour', { deAvg: 2.4, deMax: 5.1, gamutPct: 96, gamutSpace: 'sRGB' }),
        entry('e6', 44, 'note', { text: 'Left edge softer than the right at 0 diopter.' }),
      ],
    },
    {
      deviceKey: 'RTK2700|***19A3', deviceName: 'RayNeo Air 3s',
      identity: { makerName: 'Realtek', makerCode: 'RTK', model: 'RayNeo Air', productCode: 'RTK2700', serialMasked: '***19A3', nativeMode: { width: 1920, height: 1080, hz: 120 } },
      claimed: { fovDeg: 47, nits: 1800, hz: 120 },
      entries: [entry('f1', 8, 'fov', { method: 'A', hDeg: 41.3, vDeg: 23.7, dDeg: 47.2, ppd: 46.5, screenPx: { w: 1920, h: 1080 } }, 'fov-overlay')],
    },
  ];
}

export async function fixtureLan(): Promise<LanStatus> {
  const url = 'http://192.168.1.20:47820/?pin=482915';
  const qrSvg = await QRCode.toString(url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
  return {
    enabled: true, port: 47820, ips: ['192.168.1.20'], pin: '482915', url, urls: [url], qrSvg,
    peers: [
      { id: 'p1', name: 'Laptop (RayNeo)', role: 'app-client', addr: '192.168.1.31', offsetMs: -12.34, rttMs: 2.1, spreadMs: 0.2, lastErrorMs: 1.8, state: 'revealed', display: { w: 1920, h: 1080, hz: 120, dpr: 1 } },
      { id: 'p2', name: 'Browser (Android)', role: 'browser-client', addr: '192.168.1.44', offsetMs: 305.7, rttMs: 9.8, spreadMs: 0.9, lastErrorMs: 6.4, state: 'revealed' },
      { id: 'p3', name: 'Phone remote', role: 'remote', addr: '192.168.1.52', offsetMs: null, rttMs: 7.5, spreadMs: null, lastErrorMs: null, state: 'idle' },
    ],
    joined: null,
    lastRun: { runId: 'r1', testId: 'pixels', startAtHostWallMs: 0, peers: [], spreadMs: 6.4, stragglers: [] },
    error: null,
  };
}

export function fixtureProfiles(): CameraProfile[] {
  return [{ name: 'Osmo Pocket 3 wide', imageW: 1440, imageH: 810, cx: 720, cy: 405, focalPx: 1312.4, k1: -0.104, residualPx: 0.21 }];
}

export function fixturePlaylists() {
  const c = copyPlaylist(presetPlaylist(), 1_700_000_000_000, () => 0.5);
  c.title = 'Glasses A vs B';
  c.overlay.deviceLabel = 'VITURE Beast';
  c.steps = c.steps.slice(0, 5);
  return [c];
}

/**
 * Pack manager fixtures for `npm run shot -- --panel --media-popover`. Pick one with GGXR_SHOT_PACKS=<name>:
 * default (installed + update available), downloading, verify-error, off (downloads off), fresh (nothing installed).
 */
export function fixturePacks(name: string, flavor: 'local' | 'public'): { settings: PackSettings; statuses: PackStatus[] } {
  const settings: PackSettings = {
    downloadsEnabled: name !== 'off', noticeSeen: name !== 'off', configured: true, flavor,
    installDir: FIXTURE_PACKS_DIR, canCopyFromFolder: true, firstRun: null,
  };
  const pub: PackStatus = {
    pack: 'public',
    installed: { version: '2026.11.17', dir: path.win32.join(settings.installDir, 'public'), source: 'download', bytes: 3_402_000_000 },
    available: { version: '2026.12.01', totalBytes: 3_518_000_000, tag: 'pack-public-2026.12.01' },
    state: 'update',
  };
  const loc: PackStatus = {
    pack: 'local',
    installed: { version: '2026.11.17', dir: path.win32.join(settings.installDir, 'local'), source: 'folder', bytes: 41_300_000_000 },
    available: null,
    state: 'installed',
  };
  if (name === 'downloading') {
    pub.state = 'downloading';
    pub.progress = { doneBytes: 1_204_000_000, totalBytes: 3_518_000_000, bytesPerSec: 18_400_000, file: 'video/oled-demo-hdr10-4k.mp4' };
  } else if (name === 'error') {
    pub.state = 'error';
    pub.error = 'Connection lost: ECONNRESET (while downloading video.oled-demo.part2.mp4)';
  } else if (name === 'fresh') {
    pub.installed = null; pub.state = 'none';
    loc.installed = null; loc.state = 'none';
  } else if (name === 'off') {
    pub.state = 'installed'; pub.available = null;
  }
  return { settings, statuses: flavor === 'public' ? [pub] : [loc, pub] };
}

/** A real Windows path (built with path.win32 so the separators are real, never typed as escapes in a string). */
export const FIXTURE_PACKS_DIR: string = path.win32.join('D:', 'kit', 'media', 'packs');

/** App update fixtures: available, current, unconfigured, off, local, downloading, error. They always show the public zip build. */
export function fixtureUpdates(name: string): UpdateState {
  const base: UpdateState = { mode: 'zip', flavor: 'public', version: '0.1.0', enabled: true, noticeSeen: true, configured: true, status: 'idle' };
  const notes = ['Faster pack downloads with resume.', 'New: LAN sync clock check.', 'Fixed: the Uniformity test on 4K panels.', '<b>Tags in notes stay literal</b>'];
  switch (name) {
    case 'off': return { ...base, enabled: false, noticeSeen: false };
    case 'unconfigured': return { ...base, configured: false };
    case 'current': return { ...base, status: 'current', lastChecked: Date.now() - 120_000 };
    case 'private': case 'local': return { ...base, mode: 'disabled', flavor: 'local', enabled: false };
    case 'error': return { ...base, status: 'error', error: 'Connection problem: ENOTFOUND', lastChecked: Date.now() - 60_000 };
    case 'downloading': return { ...base, mode: 'nsis', status: 'downloading', info: { version: '0.2.0', name: 'GGXR Test Kit 0.2.0', notes, canOpenPage: false }, progress: { percent: 42, bytesPerSec: 9_800_000 }, lastChecked: Date.now() - 30_000 };
    default: return { ...base, status: 'available', info: { version: '0.2.0', name: 'GGXR Test Kit 0.2.0', notes, canOpenPage: true }, lastChecked: Date.now() - 30_000 };
  }
}

/** Estimated power fixtures (made-up numbers): every kind on the first card, an added draw "too small" on the second. */
export function withPowerFixture(cards: DeviceScorecard[]): DeviceScorecard[] {
  const at = (i: number): string => new Date(Date.UTC(2026, 11, 18, 15, i)).toISOString();
  const st = (watts: number, plusMinus: number) => ({ watts, plusMinus, updates: 9, seconds: 90 });
  const sets: Record<string, unknown>[][] = [
    [
      { source: 'battery', platform: 'windows', ...st(9.42, 0.31) },
      { source: 'gpu', platform: 'windows', gpu: 'NVIDIA GeForce RTX 4050 Laptop GPU', ...st(6.1, 1) },
      { source: 'added-draw', platform: 'windows', outcome: 'value', watts: 2.83, plusMinus: 0.42, without: st(9.42, 0.31), with: st(12.25, 0.28), pattern: 'Mid grey, full screen', warnings: ['Screen brightness could not be checked'] },
      { source: 'meter', watts: 2.1 },
    ],
    [{ source: 'added-draw', platform: 'windows', outcome: 'too-small', plusMinus: 0.6, without: st(9.4, 0.4), with: st(9.7, 0.45), pattern: 'Mid grey, full screen', warnings: [] }],
  ];
  return cards.map((c, n) => ({ ...c, entries: [...c.entries, ...(sets[n] ?? []).map((data, i) => ({ id: `power-${n}-${i}`, at: at(n * 10 + i), kind: 'power' as const, data }))] }));
}

export const fixtureGpu = (): GpuResult => ({ ok: true, gpus: [{ name: 'NVIDIA GeForce RTX 4050 Laptop GPU', watts: 6.1, plusMinus: 1, updates: 8, seconds: 9 }, { name: 'AMD graphics' }] });

/** "My media" rows for the panel capture: a playable clip, an HDR one, one nothing can decode, and a song. */
export function fixtureMyMedia(): MyMediaState {
  const mb = 1024 * 1024;
  return {
    dir: 'C:\\Apps\\GGXR Test Kit\\data\\my-media', usedBytes: 301 * mb, limits: WINDOWS_LIMITS,
    entries: [
      { id: 'own:1', title: 'Beach walk', kind: 'video', bytes: 84 * mb, probe: { container: 'mp4', hdr: 'sdr', durationSec: 62, video: { codec: 'h264', codecString: 'avc1.640028', width: 1920, height: 1080, fps: 60, bitDepth: 8, transfer: 1 }, audio: { codec: 'aac', codecString: 'mp4a.40.2' } } },
      { id: 'own:2', title: 'City at night (HDR)', kind: 'video', bytes: 210 * mb, probe: { container: 'mp4', hdr: 'pq', durationSec: 95, video: { codec: 'hevc', codecString: 'hvc1.2.4.L153.B0', width: 3840, height: 2160, fps: 59.94, bitDepth: 10, transfer: 16 }, audio: { codec: 'aac', codecString: 'mp4a.40.2' } } },
      { id: 'own:3', title: 'Old camcorder tape', kind: 'video', bytes: 2 * mb, probe: { container: 'mp4', hdr: 'unknown', video: { codec: 'mpeg4', codecString: 'mp4v.20.9', width: 720, height: 576 } } },
      { id: 'own:4', title: 'My demo song', kind: 'audio', bytes: 5 * mb, probe: { container: 'mp3', hdr: 'unknown', durationSec: 201, audio: { codec: 'mp3', codecString: 'mp4a.6B' } } },
    ],
  };
}

/** Fallback when shot mode knows no display. */
const NO_DISPLAY = { pixels: { width: 1920, height: 1080 }, refreshRate: 60 };

/** Mode list of the selected display: its own size at its rate (and 60 Hz), plus 720p. Nothing is ever applied. */
export function fixtureModes(d: Pick<DisplayDescriptor, 'pixels' | 'refreshRate'> = NO_DISPLAY): ModeListResult {
  const { width: w, height: h } = d.pixels;
  const hz = d.refreshRate || 60;
  const rates = [...new Set([hz, 60])].sort((a, b) => b - a);
  return {
    supported: true, device: '\\\\.\\DISPLAY2', current: { w, h, hz, bpp: 32 },
    modes: [...rates.map((r) => ({ w, h, hz: r, bpp: 32 })), { w: 1280, h: 720, hz: 60, bpp: 32 }],
  };
}

/** The link line of the selected display: same size and rate as the display itself, so captures show no mismatch. */
export function fixtureLink(d: Pick<DisplayDescriptor, 'pixels' | 'refreshRate'> = NO_DISPLAY): LinkResult {
  return { supported: true, link: { output: 'DisplayPort', targetName: 'Fixture', width: d.pixels.width, height: d.pixels.height, hz: d.refreshRate || 60, scanLine: 'progressive', bitsPerColor: 10, hdr: false, hdrSupported: true, colorEncoding: 'RGB', sdrWhiteNits: 240 } };
}
