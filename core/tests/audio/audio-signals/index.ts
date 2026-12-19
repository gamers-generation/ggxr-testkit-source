// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, MediaItem, TestContext, TestModule } from '../../../types';
import { FULL, h, MONO, releaseMedia } from '../../media/_shared/dom';
import { EMPTY_PACK_MESSAGE, makeSupports, pickVariant, stepPlaylist, variantUrl } from '../../media/_shared/playlist';
import { perfToAudioTime, planAudioStart, PhaseSync } from '../../media/_shared/phase';
import { fmtDb, rms } from '../_shared/levels';
import {
  clampLevelDb, DEFAULT_LEVEL_DB, FS, makePinkLoop, makeSweep, renderChannelId, renderPolarity,
  signalState, SIGNALS, type SignalId,
} from './signals';

export const VOLUME_NOTE = 'Set your system volume to your reference level first. Playback always starts at the level below and fades in.';
export const RAMP_SEC = 0.05;

export type Entry = { type: 'live'; id: SignalId; label: string } | { type: 'file'; item: MediaItem; label: string };

/** Built-in signals first, then the pack's 'signal' audio files. */
export function buildEntries(files: MediaItem[]): Entry[] {
  return [
    ...SIGNALS.map((s): Entry => ({ type: 'live', id: s.id, label: s.label })),
    ...files.map((item): Entry => ({ type: 'file', item, label: `File: ${item.title}` })),
  ];
}

export interface LiveBuffers { left: Float32Array; right: Float32Array }

/** Stereo sample data for a live signal (pure). */
export function renderLive(id: SignalId, p: { levelDb: number; sweepSec: number; rattleSec: number }): LiveBuffers {
  switch (id) {
    case 'channel': return renderChannelId(FS, p.levelDb);
    case 'sweep': { const s = makeSweep(FS, p.sweepSec, 20, 20000, p.levelDb); return { left: s, right: s }; }
    case 'rattle': { const s = makeSweep(FS, p.rattleSec, 20, 200, p.levelDb); return { left: s, right: s }; }
    case 'pink': { const s = makePinkLoop(FS, 10, p.levelDb, 1).samples; return { left: s, right: s }; }
    case 'polarity': return renderPolarity(FS, p.levelDb);
  }
}

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

interface Chain { src: any; gain: any; startedAt: number }

let ctx: TestContext | null = null;
let root: HTMLElement | null = null;
let ac: any = null;
let chain: Chain | null = null;
let audioEl: HTMLAudioElement | null = null;
let entries: Entry[] = [];
let index = 0;
let playing = false;
let levelDb = DEFAULT_LEVEL_DB;
let sweepSec = 20;
let rattleSec = 20;
let timer: ReturnType<typeof setInterval> | null = null;
let token = 0;
let ui: { label: HTMLElement; name: HTMLElement; detail: HTMLElement; level: HTMLElement; status: HTMLElement; note: HTMLElement } | null = null;
let fileMsg = '';
let shownDb = DEFAULT_LEVEL_DB;
let limitedNote = '';
let fileSync: PhaseSync | null = null;

function readParams(p: Record<string, unknown>): void {
  levelDb = clampLevelDb(num(p.level, DEFAULT_LEVEL_DB));
  sweepSec = Math.max(2, Math.min(120, num(p.sweepSec, 20)));
  rattleSec = Math.max(2, Math.min(120, num(p.rattleSec, 20)));
}

function stopChain(): void {
  const c = chain; chain = null;
  if (c && ac) {
    const t = ac.currentTime;
    try {
      c.gain.gain.cancelScheduledValues?.(t);
      c.gain.gain.setValueAtTime(c.gain.gain.value ?? 1, t);
      c.gain.gain.linearRampToValueAtTime(0, t + RAMP_SEC);
      c.src.stop(t + RAMP_SEC + 0.01);
    } catch { /* already stopped */ }
  }
}

function rampVolume(el: HTMLAudioElement, to: number, then?: () => void): void {
  const from = el.volume;
  const steps = 5;
  let i = 0;
  const id = setInterval(() => {
    i++;
    el.volume = Math.min(1, Math.max(0, from + ((to - from) * i) / steps));
    if (i >= steps) { clearInterval(id); then?.(); }
  }, (RAMP_SEC * 1000) / steps);
}

function stopFile(): void {
  fileSync?.stop(); fileSync = null;
  const el = audioEl; audioEl = null;
  if (!el) return;
  rampVolume(el, 0, () => releaseMedia(el));
}

function stopAll(): void { token++; stopChain(); stopFile(); }

async function startEntry(): Promise<void> {
  const e = entries[index];
  if (!e || !ctx) return;
  const tok = ++token;
  stopChain(); stopFile();
  fileMsg = '';
  if (e.type === 'live') {
    if (!ac) return;
    try { await ac.resume?.(); } catch { /* ignore */ }
    if (tok !== token) return;
    const { left, right } = renderLive(e.id, { levelDb, sweepSec, rattleSec });
    // Pink noise has a high crest factor: at high levels the peak ceiling wins, so report the real RMS.
    const noisy = e.id === 'pink' || e.id === 'polarity';
    shownDb = noisy ? 20 * Math.log10(rms(left)) : levelDb;
    limitedNote = noisy && shownDb < levelDb - 0.1 ? ' (peak-limited, below the set level)' : '';
    const buf = ac.createBuffer(2, left.length, FS);
    buf.copyToChannel(left, 0);
    buf.copyToChannel(right, 1);
    const src = ac.createBufferSource();
    src.buffer = buf; src.loop = true;
    const gain = ac.createGain();
    let t = ac.currentTime;
    let offset = 0;
    if (typeof ctx.startAtMs === 'number') {
      // Phase lock: schedule at the AudioContext time of t0 (or join at the elapsed loop position).
      const ts = ac.getOutputTimestamp?.();
      const atT0 = perfToAudioTime(ctx.startAtMs, ts, {
        currentTime: ac.currentTime, nowPerfMs: performance.now(), outputLatencySec: ac.outputLatency ?? ac.baseLatency ?? 0,
      });
      const plan = planAudioStart(ac.currentTime, atT0, left.length / FS);
      t = plan.when; offset = plan.offset;
    }
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(1, t + RAMP_SEC); // level is baked into the samples; gain never exceeds 1
    src.connect(gain); gain.connect(ac.destination);
    src.start(t, offset);
    chain = { src, gain, startedAt: t - offset };
    ctx.log('signal', { id: e.id, levelDb, sampleRate: ac.sampleRate });
  } else {
    const el = h('audio');
    const p = await pickVariant(e.item, { hdrActive: false, supports: makeSupports(el, 'audio', (globalThis as any).navigator) });
    if (tok !== token) return;
    const url = p.variant ? variantUrl(ctx, e.item, p.variant) : '';
    if (!url) { fileMsg = 'File not available in the media pack'; render(); return; }
    el.preload = 'auto'; el.loop = e.item.loop; el.volume = 0; el.src = url;
    audioEl = el;
    if (typeof ctx.startAtMs === 'number') {
      const c = ctx;
      await new Promise<void>((res) => {
        if (el.readyState >= 1) { res(); return; }
        const done = (): void => res();
        el.addEventListener('loadedmetadata', done, { once: true }); el.addEventListener('error', done, { once: true });
      });
      if (tok !== token) return;
      fileSync = new PhaseSync(el as any, { t0Ms: c.startAtMs as number, now: () => performance.now(), frameSec: 0.01, log: (n, d) => c.log(n, d) });
      fileSync.start();
    } else {
      try { await el.play(); } catch { fileMsg = 'Playback did not start (press Space)'; }
    }
    if (tok === token) rampVolume(el, 1);
    ctx.log('signal', { id: e.item.id, file: p.variant?.file, codec: p.variant?.codec });
  }
}

function elapsed(): number {
  if (audioEl) return audioEl.currentTime;
  if (chain && ac) return Math.max(0, ac.currentTime - chain.startedAt);
  return 0;
}

function render(): void {
  const e = entries[index];
  if (!ui || !ctx || !e) return;
  const t = elapsed();
  let label = '-'; let detail = ''; let lvl = '';
  if (e.type === 'live') {
    const s = signalState(e.id, t, { sweepSec, rattleSec });
    label = playing ? s.label : '-'; detail = s.detail;
    lvl = `${fmtDb(playing ? shownDb : levelDb)} RMS per channel${playing ? limitedNote : ''}`;
  } else {
    label = playing ? 'BOTH' : '-'; detail = `${e.item.purpose} (${e.item.durationSec ? Math.round(e.item.durationSec) + ' s' : 'file'})`;
    lvl = 'level as recorded in the file';
  }
  ui.label.textContent = label;
  ui.name.textContent = `${index + 1}/${entries.length}  ${e.label}`;
  ui.detail.textContent = playing ? `${detail}${fileMsg ? '  ' + fileMsg : ''}` : 'Stopped. Press Space or tap to start.';
  ui.level.textContent = lvl;
  ui.status.textContent = ctx.mediaItems({ kind: 'audio', tag: 'signal' }).length === 0
    ? `Pack files: ${EMPTY_PACK_MESSAGE}` : '';
  ctx.hud(`${e.label} | ${label} | ${lvl}${playing ? '' : ' | stopped'}`);
}

function setPlaying(on: boolean): boolean {
  playing = on;
  if (on) void startEntry(); else stopAll();
  render();
  return true;
}

function step(d: 1 | -1): boolean {
  index = stepPlaylist(index, entries.length, d);
  if (playing) void startEntry();
  render();
  return true;
}

function setLevel(d: number): boolean {
  levelDb = clampLevelDb(levelDb + d);
  if (playing && entries[index]?.type === 'live') void startEntry();
  render();
  return true;
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    readParams(context.params);
    entries = buildEntries(context.mediaItems({ kind: 'audio', tag: 'signal' }));
    const startId = typeof context.params.signal === 'string' ? context.params.signal : '';
    index = Math.max(0, entries.findIndex((x) => x.type === 'live' && x.id === startId));
    playing = false; token = 0; fileMsg = '';
    const Ctor = (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext;
    if (Ctor) {
      try { ac = new Ctor({ sampleRate: FS, latencyHint: 'playback' }); } catch { ac = new Ctor(); }
    }
    root = h('div', `${FULL}display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2vh;` +
      'background:#0b0b0b;color:#eee;font-family:system-ui,sans-serif;text-align:center;padding:4vw');
    const label = h('div', 'font-weight:800;font-size:22vw;line-height:1;letter-spacing:.02em', '-');
    const name = h('div', 'font-size:3.2vw;font-weight:600');
    const detail = h('div', `font-size:2.6vw;color:#9fd;${MONO}`);
    const level = h('div', `font-size:2.6vw;color:#ffd54a;${MONO}`);
    const note = h('div', 'font-size:1.8vw;color:#aaa;max-width:80vw', VOLUME_NOTE);
    const status = h('div', 'font-size:1.6vw;color:#888');
    root.append(label, name, detail, level, note, status);
    el.appendChild(root);
    ui = { label, name, detail, level, status, note };
    timer = setInterval(render, 100);
    render();
  },

  update(params) {
    if (!ctx) return;
    const prev = `${levelDb}|${sweepSec}|${rattleSec}`;
    ctx.params = params;
    readParams(params);
    if (prev !== `${levelDb}|${sweepSec}|${rattleSec}` && playing && entries[index]?.type === 'live') void startEntry();
    render();
  },

  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || !ctx) return false;
    switch (e.key) {
      case 'ArrowRight': return step(1);
      case 'ArrowLeft': return step(-1);
      case ' ': case 'Spacebar': case 'Enter': return setPlaying(!playing);
      case 'ArrowUp': return setLevel(1);
      case 'ArrowDown': return setLevel(-1);
      default: return false;
    }
  },

  gesture(g: Gesture) {
    if (!ctx) return false;
    if (g === 'swipe-left') return step(1);
    if (g === 'swipe-right') return step(-1);
    if (g === 'tap') return setPlaying(!playing);
    return false;
  },

  unmount() {
    if (timer) clearInterval(timer);
    timer = null;
    token++;
    stopChain();
    releaseMedia(audioEl);
    audioEl = null;
    const a = ac; ac = null;
    try { void a?.close?.(); } catch { /* ignore */ }
    root?.remove();
    root = null; ui = null; ctx = null; entries = []; playing = false;
  },
};

export default mod;
