// SPDX-License-Identifier: GPL-3.0-only
// Shootout playlists (P4): the built-in preset, validation of stored playlists, and the SyncRun built from a step.
// Pure: no DOM, no Electron.
import type { Playlist, PlaylistStep, SyncRun } from '../types';
import { resolveRef } from '../tests/aliases';

export const PRESET_ID = 'preset-shootout-standard';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const CORNERS = ['tl', 'tr', 'bl', 'br'] as const;

export const DEFAULT_OVERLAY: Playlist['overlay'] = { show: true, corner: 'tl', deviceLabel: '', showClock: true };
export const DEFAULT_SLATE: Playlist['slate'] = { flash: true, beep: true, countdownSec: 3 };

/** "Shootout standard": a slate before every step, about 10 to 20 s each. Read-only; copy it to change it. */
export function presetPlaylist(): Playlist {
  const s = (testId: string, durationSec: number, label: string, extra: Partial<PlaylistStep> = {}): PlaylistStep => ({ testId, durationSec, label, slate: true, ...extra });
  return {
    version: 1,
    id: PRESET_ID,
    title: 'Shootout standard',
    steps: [
      s('pixels', 10, 'White', { view: 'dead-pixel-hunt', params: { color: '#ffffff', loupe: false } }),
      s('pixels', 10, 'Black', { view: 'dead-pixel-hunt', params: { color: '#000000', loupe: false } }),
      s('uniformity-black', 15, 'Uniformity and black', { view: 'uniformity', params: { level: '20', zones: false } }),
      s('sharpness-text', 15, 'Text clarity', { view: 'text-clarity', params: { theme: 'light' } }),
      s('sharpness-text', 15, 'Native resolution chart', { view: 'chart-native', params: { theme: 'light' } }),
      s('motion-clarity', 20, 'Motion clarity (pursuit)', { view: 'pursuit', params: { speed: '960', bg: 'checker', lock: true } }),
      s('frame-timing', 15, 'Frame timing', { view: 'refresh-meter' }),
      s('movie-player', 20, 'Movie clip'),
      s('audio-check', 15, 'Audio check (pink noise)', { view: 'audio-signals', params: { signal: 'pink', level: -20 } }),
    ],
    overlay: { ...DEFAULT_OVERLAY },
    slate: { ...DEFAULT_SLATE },
  };
}

/** Settings a playlist step starts from where they differ from the manifest: filmed A/B takes need the clip ID card. */
export const shootoutDefaults = (testId: string): Record<string, unknown> => (testId === 'movie-player' ? { idCard: true } : {});

export const isPreset = (p: Playlist): boolean => p.id === PRESET_ID;

export function newPlaylistId(now = Date.now(), rand = Math.random): string {
  return `pl-${now.toString(36)}-${Math.floor(rand() * 0xfffff).toString(36)}`;
}

/** A copy that can be edited (new id, "(copy)" title). */
export function copyPlaylist(p: Playlist, now = Date.now(), rand = Math.random): Playlist {
  const c = JSON.parse(JSON.stringify(p)) as Playlist;
  c.id = newPlaylistId(now, rand);
  c.title = `${p.title} (copy)`;
  return c;
}

export function newBlankPlaylist(now = Date.now(), rand = Math.random): Playlist {
  return { version: 1, id: newPlaylistId(now, rand), title: 'New playlist', steps: [], overlay: { ...DEFAULT_OVERLAY }, slate: { ...DEFAULT_SLATE } };
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

export function sanitizeStep(v: unknown): PlaylistStep | null {
  if (!isObj(v) || typeof v.testId !== 'string' || !v.testId || v.testId.length > 120) return null;
  const step: PlaylistStep = { testId: v.testId, durationSec: isNum(v.durationSec) ? clamp(Math.round(v.durationSec * 10) / 10, 0, 3600) : 15 };
  if (typeof v.view === 'string' && v.view) step.view = v.view.slice(0, 120);
  if (isObj(v.params)) step.params = { ...v.params };
  if (typeof v.label === 'string' && v.label.trim()) step.label = v.label.slice(0, 80);
  if (typeof v.slate === 'boolean') step.slate = v.slate;
  // Steps saved by older versions: the id, view and params they mean now.
  const r = resolveRef(step);
  step.testId = r.testId;
  if (r.view) step.view = r.view;
  if (r.params) step.params = r.params;
  return step;
}

export function sanitizePlaylist(v: unknown): Playlist | null {
  if (!isObj(v) || typeof v.id !== 'string' || !v.id || !Array.isArray(v.steps)) return null;
  const o = isObj(v.overlay) ? v.overlay : {};
  const s = isObj(v.slate) ? v.slate : {};
  return {
    version: 1,
    id: v.id.slice(0, 80),
    title: typeof v.title === 'string' && v.title.trim() ? v.title.slice(0, 80) : 'Untitled playlist',
    steps: v.steps.slice(0, 200).map(sanitizeStep).filter((x): x is PlaylistStep => !!x),
    overlay: {
      show: typeof o.show === 'boolean' ? o.show : DEFAULT_OVERLAY.show,
      corner: (CORNERS as readonly unknown[]).includes(o.corner) ? (o.corner as Playlist['overlay']['corner']) : DEFAULT_OVERLAY.corner,
      deviceLabel: typeof o.deviceLabel === 'string' ? o.deviceLabel.slice(0, 60) : '',
      showClock: typeof o.showClock === 'boolean' ? o.showClock : DEFAULT_OVERLAY.showClock,
    },
    slate: {
      flash: typeof s.flash === 'boolean' ? s.flash : DEFAULT_SLATE.flash,
      beep: typeof s.beep === 'boolean' ? s.beep : DEFAULT_SLATE.beep,
      countdownSec: isNum(s.countdownSec) ? clamp(Math.round(s.countdownSec), 0, 10) : DEFAULT_SLATE.countdownSec,
    },
  };
}

/** Parse userData/playlists.json (or a list from the panel): bad entries are dropped, the preset is never stored. */
export function parsePlaylists(input: unknown): Playlist[] {
  let v = input;
  if (typeof input === 'string') { try { v = JSON.parse(input); } catch { return []; } }
  const list = Array.isArray(v) ? v : isObj(v) && Array.isArray(v.playlists) ? v.playlists : [];
  const seen = new Set<string>([PRESET_ID]);
  const out: Playlist[] = [];
  for (const x of list) {
    const p = sanitizePlaylist(x);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

export function stepTitle(step: PlaylistStep, titleOf: (testId: string, view?: string) => string): string {
  return step.label?.trim() || titleOf(step.testId, step.view);
}

/** Total scheduled time of a playlist in seconds (slates and gaps excluded; waiting steps count 0). */
export function totalDurationSec(p: Playlist): number {
  return p.steps.reduce((a, s) => a + s.durationSec, 0);
}

export interface BuildOpts {
  runId: string;
  titleOf(testId: string, view?: string): string;
  /** Used when the playlist's device label is blank. */
  fallbackDeviceLabel?: string;
}

/** The synced run for one step: the test, its params, the slate (when on) and the burned-in overlay (when shown). */
export function buildSyncRun(p: Playlist, index: number, o: BuildOpts): SyncRun {
  const step = p.steps[index];
  const title = stepTitle(step, o.titleOf);
  const device = p.overlay.deviceLabel.trim() || o.fallbackDeviceLabel?.trim() || '';
  const text = device ? `${device} · ${title}` : title;
  const run: SyncRun = { runId: o.runId, testId: step.testId, params: { ...shootoutDefaults(step.testId), ...(step.params ?? {}) } };
  if (step.view) run.view = step.view;
  if (step.slate !== false) run.slate = { flash: p.slate.flash, beep: p.slate.beep, countdownSec: p.slate.countdownSec, label: text };
  if (p.overlay.show) run.overlay = { text, corner: p.overlay.corner, showClock: p.overlay.showClock };
  return run;
}
