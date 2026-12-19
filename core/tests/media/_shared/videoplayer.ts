// SPDX-License-Identifier: GPL-3.0-only
// Shared full-screen video player used by movie-player and hdr-patterns.
import type { Gesture, MediaItem, MediaVariant, PadEvent, TestContext, TestModule } from '../../../types';
import { PhaseSync } from './phase';
import { SCRUB_COARSE, SCRUB_FINE, scrubDelta, trackHold, type HoldState } from '../../../runner/gamepad';
import { emptyPackScreen, FULL, h, MONO, releaseMedia } from './dom';
import {
  clampVolume, detectHdr, EMPTY_PACK_MESSAGE, filterByTag, HDR_OFF_MESSAGE, makeSupports, pickVariant,
  stepPlaylist, variantUrl, type Pick,
} from './playlist';

export interface HudState {
  title: string; index: number; total: number;
  variant: MediaVariant | null;
  width?: number; height?: number;
  hdrActive: boolean; paused: boolean; volume: number; muted: boolean;
  dropped?: number; totalFrames?: number;
  message?: string; extra?: string[];
}

/** Info lines for the HUD (pure). */
export function hudLines(s: HudState): string[] {
  const v = s.variant;
  const res = s.width && s.height ? `${s.width}x${s.height}` : v?.width && v?.height ? `${v.width}x${v.height}` : '?';
  const hdrYes = !!v?.hdr && s.hdrActive;
  const lines = [
    `${s.index + 1}/${s.total}  ${s.title}`,
    `codec ${v ? v.codec : 'n/a'}  ${res}  HDR: ${hdrYes ? 'yes' : v?.hdr ? 'no (variant is HDR but display HDR is off)' : 'no'}`,
    `dropped frames ${s.dropped ?? '?'}${s.totalFrames !== undefined ? ` / ${s.totalFrames}` : ''}  vol ${Math.round(s.volume * 100)}%${s.muted ? ' (muted)' : ''}${s.paused ? '  PAUSED' : ''}`,
  ];
  if (s.extra?.length) lines.push(...s.extra);
  if (s.message) lines.push(s.message);
  return lines;
}

export interface PlayerCfg {
  logName: string;
  /** Items for the current params (pure over ctx.mediaItems). */
  listItems(ctx: TestContext, params: Record<string, unknown>): MediaItem[];
  /** Extra HUD lines for one item. */
  extra?(item: MediaItem): string[];
  /** hdr-patterns: show a warning screen instead of playing when HDR is off. Playing SDR fallback needs an acknowledge. */
  requireHdr?: boolean;
  /** Draw an on-screen info overlay (movie-player). Pattern tests keep the pattern clean: HUD only. */
  overlay?: boolean;
}

const str = (v: unknown, d: string) => (typeof v === 'string' ? v : d);
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export const WARNING_TEXT =
  'HDR is not active on this display.\n\nWindows Settings > System > Display > turn on "Use HDR" for this monitor, ' +
  'then reopen this test.\n\nPress Enter or tap to play the SDR fallback instead (if this pattern has one). ' +
  'Left/Right or swipe to change pattern.';

export function createVideoPlayer(cfg: PlayerCfg): TestModule {
  let ctx: TestContext | null = null;
  let root: HTMLElement | null = null;
  let video: HTMLVideoElement | null = null;
  let card: HTMLElement | null = null;
  let banner: HTMLElement | null = null;
  let infoEl: HTMLElement | null = null;
  let warnEl: HTMLElement | null = null;
  let emptyEl: HTMLElement | null = null;
  let items: MediaItem[] = [];
  let index = 0;
  let token = 0;
  let pick: Pick | null = null;
  let hdrActive = false;
  let acked = false;
  let showInfo = false;
  let loop = true;
  let muted = false;
  let volume = 0.8;
  let idCard = true;
  let filter = 'all';
  let tickN = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let cardTimer: ReturnType<typeof setTimeout> | null = null;
  let bannerTimer: ReturnType<typeof setTimeout> | null = null;
  let message = '';
  let sync: PhaseSync | null = null;
  const holdL: HoldState = { heldSec: 0 };
  const holdR: HoldState = { heldSec: 0 };

  const current = (): MediaItem | undefined => items[index];

  function readParams(p: Record<string, unknown>): void {
    loop = bool(p.loop, true);
    muted = bool(p.muted, false);
    volume = clampVolume(num(p.volume, 0.8));
    idCard = cfg.overlay ? bool(p.idCard, true) : false;
    filter = str(p.filter, 'all');
  }

  function applyAv(): void {
    if (!video) return;
    video.loop = loop; video.muted = muted; video.volume = volume;
  }

  function hudState(): HudState {
    const q = video?.getVideoPlaybackQuality?.();
    const it = current();
    return {
      title: it?.title ?? '', index, total: items.length, variant: pick?.variant ?? null,
      width: video?.videoWidth || undefined, height: video?.videoHeight || undefined,
      hdrActive, paused: video?.paused ?? true, volume, muted,
      dropped: q?.droppedVideoFrames, totalFrames: q?.totalVideoFrames,
      message, extra: it && cfg.extra ? cfg.extra(it) : undefined,
    };
  }

  function refreshHud(): void {
    if (!ctx || items.length === 0) return;
    const lines = hudLines(hudState());
    ctx.hud(lines.join(' | '));
    if (infoEl && cfg.overlay) {
      infoEl.textContent = lines.join('\n');
      infoEl.style.display = showInfo && cfg.overlay ? 'block' : 'none';
    }
  }

  function showBanner(text: string): void {
    if (!banner) return;
    banner.textContent = text;
    banner.style.display = text ? 'block' : 'none';
    if (bannerTimer) clearTimeout(bannerTimer);
    if (text) bannerTimer = setTimeout(() => { if (banner) banner.style.display = 'none'; }, 6000);
  }

  function flashCard(it: MediaItem): void {
    if (!card) return;
    if (cardTimer) clearTimeout(cardTimer);
    if (!idCard) { card.style.display = 'none'; return; }
    card.textContent = `Clip: ${it.title}`;
    card.style.display = 'flex';
    cardTimer = setTimeout(() => { if (card) card.style.display = 'none'; }, 2000);
  }

  function warningNeeded(): boolean {
    return !!cfg.requireHdr && !hdrActive && !acked;
  }

  function setWarning(text: string | null): void {
    if (!warnEl) return;
    warnEl.style.display = text ? 'flex' : 'none';
    if (text) warnEl.textContent = text;
  }

  async function load(): Promise<void> {
    const it = current();
    if (!ctx || !video || !it) return;
    const tok = ++token;
    message = '';
    pick = null;
    if (card) card.style.display = 'none';
    video.pause();
    sync?.stop(); sync = null;
    if (warningNeeded()) {
      setWarning(WARNING_TEXT);
      video.removeAttribute('src');
      message = 'HDR is off: warning screen shown';
      ctx.hud(`${index + 1}/${items.length}  ${it.title} | ${WARNING_TEXT.split('\n')[0]}`);
      ctx.log('variant', { item: it.id, variant: null, hdrActive, warning: true });
      return;
    }
    const p = await pickVariant(it, { hdrActive, supports: makeSupports(video, 'video', (globalThis as any).navigator) });
    if (tok !== token || !video || !ctx) return;
    pick = p;
    const v = p.variant;
    ctx.log('variant', {
      item: it.id, codec: v?.codec ?? null, mime: v?.mime ?? null, hdr: v?.hdr ?? false, file: v?.file ?? null,
      hdrActive, sdrFallback: p.sdrFallback, message: p.message,
    });
    message = p.message;
    if (cfg.requireHdr && p.hdrOnlyWhileOff) {
      setWarning(`${WARNING_TEXT.split('\n\n')[0]}\n\nThis pattern has no SDR fallback in the pack.`);
      video.removeAttribute('src');
      refreshHud();
      return;
    }
    setWarning(null);
    if (!v) { video.removeAttribute('src'); showBanner(p.message); refreshHud(); return; }
    const url = variantUrl(ctx, it, v);
    if (!url) { message = 'File missing from the media pack'; showBanner(message); refreshHud(); return; }
    if (p.sdrFallback && !cfg.requireHdr) showBanner(HDR_OFF_MESSAGE); else showBanner('');
    video.preload = 'auto';
    video.src = url;
    applyAv();
    flashCard(it);
    refreshHud();
    if (typeof ctx.startAtMs === 'number') {
      // Phase lock: wait for metadata, then PhaseSync pauses at 0 and starts at t0 (or joins mid-loop).
      const vid = video; const c = ctx;
      await new Promise<void>((res) => {
        if (vid.readyState >= 1) { res(); return; }
        const done = (): void => { vid.removeEventListener('loadedmetadata', done); vid.removeEventListener('error', done); res(); };
        vid.addEventListener('loadedmetadata', done); vid.addEventListener('error', done);
      });
      if (tok !== token || !video || !ctx) return;
      sync = new PhaseSync(vid as any, {
        t0Ms: c.startAtMs as number, now: () => performance.now(),
        frameSec: 1 / (pick?.variant && (pick.variant as any).fps ? (pick.variant as any).fps : 30),
        log: (n, d) => c.log(n, d),
      });
      sync.start();
    } else {
      try { await video.play(); } catch {
        message = 'Playback did not start (press Space)';
      }
    }
    if (tok === token) refreshHud();
  }

  function step(d: 1 | -1): boolean {
    if (items.length === 0) return false;
    index = stepPlaylist(index, items.length, d);
    void load();
    return true;
  }

  function togglePause(): boolean {
    if (!video || items.length === 0) return false;
    if (warningNeeded()) { acked = true; void load(); return true; }
    if (video.paused) void video.play()?.catch?.(() => {}); else video.pause();
    refreshHud();
    return true;
  }

  function setVolume(v: number): boolean {
    volume = clampVolume(Math.round(v * 100) / 100);
    applyAv();
    refreshHud();
    return true;
  }

  function rebuild(): void {
    if (!ctx) return;
    const all = cfg.listItems(ctx, ctx.params);
    items = filterByTag(all, filter);
    index = 0;
    if (all.length === 0) return;
    if (items.length === 0) { message = `No items match "${filter}"`; ctx.hud(message); return; }
    void load();
  }

  function onTick(): void {
    if (!ctx || !video) return;
    tickN++;
    refreshHud();
    if (tickN % 5 === 0 && current()) {
      const q = video.getVideoPlaybackQuality?.();
      ctx.log('playback', {
        item: current()!.id, t: video.currentTime, paused: video.paused,
        dropped: q?.droppedVideoFrames, total: q?.totalVideoFrames,
        codec: pick?.variant?.codec, hdr: !!pick?.variant?.hdr && hdrActive,
      });
    }
  }

  return {
    mount(el, context) {
      ctx = context; token = 0; tickN = 0; acked = false; showInfo = false; message = '';
      readParams(context.params);
      hdrActive = detectHdr(context);
      const all = cfg.listItems(context, context.params);
      if (all.length === 0) {
        emptyEl = emptyPackScreen(el);
        context.hud(EMPTY_PACK_MESSAGE);
        return;
      }
      root = h('div', `${FULL}background:#000;overflow:hidden;`);
      video = h('video', 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;');
      video.preload = 'auto';
      video.playsInline = true;
      root.appendChild(video);
      card = h('div', `${FULL}display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.55);` +
        'color:#fff;font:700 8vw system-ui,sans-serif;text-align:center;padding:4vw;pointer-events:none');
      banner = h('div', `position:absolute;left:0;right:0;top:0;display:none;background:rgba(0,0,0,.7);color:#ffd54a;${MONO}` +
        'font-size:22px;padding:10px 16px;text-align:center;pointer-events:none');
      infoEl = h('div', `position:absolute;left:12px;bottom:12px;display:none;white-space:pre;background:rgba(0,0,0,.7);color:#9f9;${MONO}` +
        'font-size:18px;padding:8px 12px;pointer-events:none');
      warnEl = h('div', `${FULL}display:none;align-items:center;justify-content:center;white-space:pre-wrap;text-align:center;` +
        'background:#101010;color:#ffd54a;font:600 28px system-ui,sans-serif;padding:6vw');
      root.append(card, banner, infoEl, warnEl);
      el.appendChild(root);
      video.addEventListener('error', () => {
        message = 'Video error: the file could not be decoded';
        ctx?.log('playback', { error: true, item: current()?.id });
        refreshHud();
      });
      applyAv();
      timer = setInterval(onTick, 1000);
      rebuild();
    },

    update(params) {
      if (!ctx || !video) return;
      const prevFilter = filter;
      ctx.params = params;
      readParams(params);
      applyAv();
      if (filter !== prevFilter) rebuild(); else refreshHud();
    },

    key(e) {
      if (e.ctrlKey || e.metaKey || e.altKey || !ctx || items.length === 0) return false;
      switch (e.key) {
        case 'ArrowRight': return step(1);
        case 'ArrowLeft': return step(-1);
        case ' ': case 'Spacebar': return togglePause();
        case 'Enter': if (warningNeeded()) return togglePause(); return false;
        case 'ArrowUp': return setVolume(volume + 0.05);
        case 'ArrowDown': return setVolume(volume - 0.05);
        case 'i': case 'I': showInfo = !showInfo; refreshHud(); return true;
        default: return false;
      }
    },

    /** Controller sticks: left = scrub (speed follows deflection, ramps up when held), right = fine scrub. A phase-locked
     *  (synced) run is never seeked. */
    pad(e: PadEvent) {
      const used = ctx && video && items.length > 0 && !sync && !warningNeeded();
      const d = scrubDelta(e.lx, e.dtSec, holdL.heldSec, SCRUB_COARSE) + scrubDelta(e.rx, e.dtSec, holdR.heldSec, SCRUB_FINE);
      trackHold(holdL, e.lx, e.dtSec); // the ramp counts from the next frame on
      trackHold(holdR, e.rx, e.dtSec);
      if (!used || !video || d === 0) return false;
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
      video.currentTime = Math.min(dur, Math.max(0, video.currentTime + d));
      return true;
    },

    gesture(g: Gesture) {
      if (!ctx || items.length === 0) return false;
      switch (g) {
        case 'swipe-left': return step(1);
        case 'swipe-right': return step(-1);
        case 'tap': return togglePause();
        case 'swipe-up': return setVolume(volume + 0.05);
        case 'swipe-down': return setVolume(volume - 0.05);
        default: return false;
      }
    },

    unmount() {
      token++;
      sync?.stop(); sync = null;
      if (timer) clearInterval(timer);
      if (cardTimer) clearTimeout(cardTimer);
      if (bannerTimer) clearTimeout(bannerTimer);
      timer = null; cardTimer = null; bannerTimer = null;
      releaseMedia(video);
      root?.remove();
      emptyEl?.remove();
      video = null; root = null; card = null; banner = null; infoEl = null; warnEl = null; emptyEl = null;
      ctx = null; items = []; pick = null;
    },
  };
}
