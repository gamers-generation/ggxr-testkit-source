// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, MediaItem, TestContext, TestModule } from '../../../types';
import { emptyPackScreen, FULL, h, MONO, releaseMedia } from '../../media/_shared/dom';
import {
  clampVolume, EMPTY_PACK_MESSAGE, filterByTag, fmtDuration, makeSupports, pickVariant, stepPlaylist, variantUrl,
} from '../../media/_shared/playlist';
import { alignToHost, isMissing, missingMessage, readSyncList } from '../../../media/sync-list';
import { PhaseSync } from '../../media/_shared/phase';
import { fmtDb, meterFill, meterFromSamples, peakHold } from '../_shared/levels';
import { SeekStepper, seekTarget } from '../../../runner/seek';
import { createPlayBar, type PlayBar } from '../../media/_shared/playbar';
import { SYNC_SEEK_MESSAGE } from '../../media/_shared/videoplayer';

export const FADE_MS = 1000;
export const VOLUME_STEP = 0.05;

/** Audio items tagged 'music': the pack's and the user's own. `filter` 'own' = only "My media". */
export const listTracks = (ctx: Pick<TestContext, 'mediaItems'>, filter = 'all'): MediaItem[] =>
  filterByTag(ctx.mediaItems({ kind: 'audio', tag: 'music' }), filter);

/** Fade-in volume at `elapsedMs` towards `target` (never above target, never above 1). */
export function fadeVolume(elapsedMs: number, target: number, fadeMs = FADE_MS): number {
  const t = clampVolume(target);
  return fadeMs <= 0 ? t : t * Math.min(1, Math.max(0, elapsedMs / fadeMs));
}

let ctx: TestContext | null = null;
let root: HTMLElement | null = null;
let emptyEl: HTMLElement | null = null;
let audio: HTMLAudioElement | null = null;
let ac: any = null;
let analyser: any = null;
let tracks: MediaItem[] = [];
let index = 0;
let volume = 0.5;
let loop = false;
let token = 0;
let fadeTimer: ReturnType<typeof setInterval> | null = null;
let meterTimer: ReturnType<typeof setInterval> | null = null;
let hold = { db: -120, ageMs: 0 };
let buf: Float32Array | null = null;
let msg = '';
let filter = 'all';
let syncList: ReturnType<typeof readSyncList> = null;
let sync: PhaseSync | null = null;
let bar: PlayBar | null = null;
const seeker = new SeekStepper();
let ui: { title: HTMLElement; info: HTMLElement; rmsBar: HTMLElement; peakBar: HTMLElement; readout: HTMLElement } | null = null;

function clearFade(): void { if (fadeTimer) clearInterval(fadeTimer); fadeTimer = null; }

function fadeIn(el: HTMLAudioElement): void {
  clearFade();
  const t0 = Date.now();
  el.volume = 0;
  fadeTimer = setInterval(() => {
    el.volume = fadeVolume(Date.now() - t0, volume);
    if (Date.now() - t0 >= FADE_MS) clearFade();
  }, 50);
}

function closeAc(): void {
  const a = ac; ac = null; analyser = null;
  try { void a?.close?.(); } catch { /* ignore */ }
}

/** Route the element through an analyser. Needs a CORS-clean source: on error the caller retries without it. */
function attachAnalyser(el: HTMLAudioElement): void {
  const Ctor = (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext;
  if (!Ctor) return;
  ac = new Ctor();
  const src = ac.createMediaElementSource(el);
  analyser = ac.createAnalyser();
  analyser.fftSize = 2048;
  src.connect(analyser);
  analyser.connect(ac.destination);
  buf = new Float32Array(analyser.fftSize);
}

async function loadTrack(analyse = true): Promise<void> {
  const item = tracks[index];
  if (!ctx || !item) return;
  const tok = ++token;
  clearFade();
  sync?.stop(); sync = null;
  releaseMedia(audio); audio = null; closeAc();
  msg = '';
  if (isMissing(item)) {
    msg = missingMessage(item.title);
    ctx.log('missing-media', { title: item.title });
    render();
    return;
  }
  const probe = h('audio');
  const p = await pickVariant(item, { hdrActive: false, supports: makeSupports(probe, 'audio', (globalThis as any).navigator) });
  if (tok !== token || !ctx) return;
  const url = p.variant ? variantUrl(ctx, item, p.variant) : '';
  if (!url) { msg = 'No playable file for this track'; render(); return; }
  const el = h('audio');
  el.preload = 'auto';
  el.loop = loop;
  if (analyse) el.crossOrigin = 'anonymous';
  el.addEventListener('error', () => {
    if (tok !== token) return;
    if (analyse) { void loadTrack(false); return; } // retry without the meter route
    msg = 'Audio error: the file could not be decoded';
    render();
  });
  el.addEventListener('ended', () => { if (tok === token && !loop) step(1); });
  el.src = url;
  audio = el;
  const r = ctx.resume?.item === item.id && typeof ctx.resume.time === 'number' ? ctx.resume : null;
  if (r) { delete ctx.resume; el.currentTime = r.time as number; }
  if (analyse) { try { attachAnalyser(el); } catch { closeAc(); } } else msg = 'Meter unavailable for this source';
  ctx.log('track', { id: item.id, codec: p.variant?.codec, meter: !!analyser });
  try {
    await ac?.resume?.();
    if (typeof ctx.startAtMs === 'number') {
      const c = ctx;
      await new Promise<void>((res) => {
        if (el.readyState >= 1) { res(); return; }
        el.addEventListener('loadedmetadata', () => res(), { once: true }); el.addEventListener('error', () => res(), { once: true });
      });
      if (tok !== token) return;
      sync = new PhaseSync(el as any, { t0Ms: c.startAtMs as number, now: () => performance.now(), frameSec: 0.01, log: (n, d) => c.log(n, d) });
      sync.start();
      fadeIn(el);
    } else if (r?.paused !== true) { await el.play(); fadeIn(el); }
  } catch { msg = 'Playback did not start (press Space)'; }
  render();
}

function render(): void {
  const it = tracks[index];
  if (!ui || !ctx || !it) return;
  ui.title.textContent = it.title;
  ui.info.textContent = `${index + 1}/${tracks.length}  ${it.purpose}${it.durationSec ? '  ' + fmtDuration(it.durationSec) : ''}` +
    `  vol ${Math.round(volume * 100)}%${audio?.paused ? '  PAUSED' : ''}${msg ? '  ' + msg : ''}`;
  ctx.hud(`${it.title} | ${index + 1}/${tracks.length} | vol ${Math.round(volume * 100)}%${audio?.paused ? ' | paused' : ''}`);
}

function meterTick(): void {
  if (!ui) return;
  let rmsDb = -120; let peakDb = -120;
  if (analyser && buf && audio && !audio.paused) {
    analyser.getFloatTimeDomainData(buf);
    ({ rmsDb, peakDb } = meterFromSamples(buf));
  }
  hold = peakHold(hold, peakDb, 50);
  ui.rmsBar.style.width = `${(meterFill(rmsDb) * 100).toFixed(1)}%`;
  ui.peakBar.style.left = `${(meterFill(hold.db) * 100).toFixed(1)}%`;
  ui.readout.textContent = analyser ? `RMS ${fmtDb(rmsDb)}   peak ${fmtDb(peakDb)}   hold ${fmtDb(hold.db)}` : 'meter unavailable';
}

function step(d: 1 | -1): boolean {
  if (tracks.length === 0) return false;
  index = stepPlaylist(index, tracks.length, d);
  void loadTrack();
  return true;
}

function togglePause(): boolean {
  if (!audio) return tracks.length > 0;
  if (audio.paused) { void audio.play()?.catch?.(() => {}); fadeIn(audio); } else { clearFade(); audio.pause(); }
  render();
  return true;
}

function setVolume(v: number): boolean {
  volume = clampVolume(Math.round(v * 100) / 100);
  clearFade();
  if (audio) audio.volume = volume;
  render();
  return true;
}

/** Step seek. Play or pause stays as it is; a synced run cannot move on its own. */
function seek(seconds: number): void {
  if (!ctx || !audio) return;
  if (typeof ctx.startAtMs === 'number') { bar?.show(SYNC_SEEK_MESSAGE); return; }
  audio.currentTime = seekTarget(audio.currentTime, seconds, audio.duration);
  bar?.show('');
}

/** After any input: the playback bar. */
function shown(used: boolean): boolean {
  if (used) bar?.show('');
  return used;
}

function playlist(c: TestContext): MediaItem[] {
  return syncList ? alignToHost(c.mediaItems({ kind: 'audio', tag: 'music' }), syncList, 'audio') : listTracks(c, filter);
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context; token = 0; msg = ''; hold = { db: -120, ageMs: 0 };
    volume = clampVolume(typeof context.params.volume === 'number' ? context.params.volume : 0.5);
    loop = context.params.loop === true;
    filter = typeof context.params.filter === 'string' ? context.params.filter : 'all';
    syncList = readSyncList(context.params);
    tracks = playlist(context);
    index = Math.max(0, tracks.findIndex((t) => t.id === context.resume?.item));
    if (typeof context.resume?.volume === 'number') volume = clampVolume(context.resume.volume);
    if (tracks.length === 0) {
      emptyEl = emptyPackScreen(el);
      context.hud(filter === 'own' ? 'No music in My media: add some in the Media menu' : EMPTY_PACK_MESSAGE);
      if (filter === 'own') emptyEl.textContent = 'No music in My media: add some in the Media menu';
      return;
    }
    root = h('div', `${FULL}display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3vh;` +
      'background:#0b0b0b;color:#eee;font-family:system-ui,sans-serif;text-align:center;padding:4vw');
    const title = h('div', 'font-weight:800;font-size:6vw');
    const info = h('div', `font-size:2vw;color:#9fd;white-space:pre-wrap;${MONO}`);
    const track = h('div', 'position:relative;width:70vw;height:4vh;background:#222;border-radius:4px;overflow:hidden');
    const rmsBar = h('div', 'position:absolute;left:0;top:0;bottom:0;width:0;background:#4c8');
    const peakBar = h('div', 'position:absolute;top:0;bottom:0;width:3px;left:0;background:#fd4');
    track.append(rmsBar, peakBar);
    const readout = h('div', `font-size:1.8vw;color:#ffd54a;${MONO}`);
    root.append(title, info, track, readout);
    el.appendChild(root);
    ui = { title, info, rmsBar, peakBar, readout };
    seeker.reset();
    bar = createPlayBar(root, () => {
      const it = tracks[index];
      if (!it) return null;
      return { title: it.title, position: audio?.currentTime ?? 0, duration: audio?.duration || it.durationSec || NaN };
    });
    meterTimer = setInterval(meterTick, 50);
    render();
    void loadTrack();
  },

  update(params) {
    if (!ctx) return;
    ctx.params = params;
    const next = readSyncList(params);
    const nextFilter = typeof params.filter === 'string' ? params.filter : 'all';
    if (nextFilter !== filter) {
      filter = nextFilter;
      syncList = next;
      const list = playlist(ctx);
      if (list.length > 0 && ui) { tracks = list; index = 0; void loadTrack(); }
    }
    volume = clampVolume(typeof params.volume === 'number' ? params.volume : volume);
    loop = params.loop === true;
    if (audio) { audio.loop = loop; if (!fadeTimer) audio.volume = volume; }
    render();
  },

  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || !ctx || tracks.length === 0) return false;
    switch (e.key) {
      case 'ArrowRight': return shown(step(1));
      case 'ArrowLeft': return shown(step(-1));
      case ' ': case 'Spacebar': return shown(togglePause());
      case 'ArrowUp': return shown(setVolume(volume + VOLUME_STEP));
      case 'ArrowDown': return shown(setVolume(volume - VOLUME_STEP));
      default: return false;
    }
  },

  /** Controller sticks (and D-pad left / right): seek in steps. Always claimed, so the sticks never change settings. */
  pad(e) {
    const d = seeker.step(e, e.dtSec);
    if (d !== 0) seek(d);
    return true;
  },

  gesture(g: Gesture) {
    if (!ctx || tracks.length === 0) return false;
    if (g === 'swipe-left') return shown(step(1));
    if (g === 'swipe-right') return shown(step(-1));
    if (g === 'tap') return shown(togglePause());
    if (g === 'swipe-up') return shown(setVolume(volume + VOLUME_STEP));
    if (g === 'swipe-down') return shown(setVolume(volume - VOLUME_STEP));
    return false;
  },

  snapshot() {
    const it = tracks[index];
    if (!it || !audio) return null;
    return { item: it.id, time: audio.currentTime || 0, paused: audio.paused, volume, localOnly: audio.src.startsWith('blob:') };
  },

  unmount() {
    token++;
    sync?.stop(); sync = null;
    clearFade();
    if (meterTimer) clearInterval(meterTimer);
    meterTimer = null;
    bar?.hide(); bar = null;
    releaseMedia(audio); audio = null;
    closeAc();
    root?.remove(); emptyEl?.remove();
    root = null; emptyEl = null; ui = null; ctx = null; tracks = []; buf = null;
  },
};

export default mod;
