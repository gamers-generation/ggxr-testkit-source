// SPDX-License-Identifier: GPL-3.0-only
// Test window host: receives run-test over IPC, mounts the test module full-viewport.
import type { DisplayInfo, Gesture, MediaItem, TestContext, TestEntry, TestModule } from '../types';
import type { QuickPrompt, RunTestPayload, StartAt } from '../../app/shared';
import { discoverTests, isSuite, type RegistryEntry } from './loader';
import { defaultParams } from './params';
import { pacingMessage, pacingMismatch } from '../../app/pacing';
import { IntervalWindow, startFrameClock, estimateHz, median, type FrameClock } from './frameclock';
import { filterMedia, mediaUrl } from './media';
import { stepRepeat, testEffects, type RepeatState } from './gamepad';
import { sharedPad, type PadFrame } from './padinput';
import type { HintContext } from './padconfig';
import type { Analog } from './gamepad';
import { PadHints } from '../ui/padhints';
import { adjustable, adjustParam, describeParam, wrapIndex } from './padadjust';
import { GestureRecognizer, gestureToKey, type RecognizedGesture } from './gestures';
import './chrome.css';
import { OVERLAY_CSS, OVERLAY_CLOCK_CSS, cornerCss, fmtElapsed, slateParams, slateTotalMs } from './overlay';
import { promptKey, promptPad } from './prompt';
import { ModeOverlay, modePromptKey, modePromptPad } from './modeprompt';
import { createSyncSlate } from '../tests/motion/sync-slate/index';
import slateManifest from '../tests/motion/sync-slate/manifest.json';

const api = window.ggxr;
const stage = document.getElementById('stage') as HTMLElement;
const hudEl = document.getElementById('hud') as HTMLElement;
const gateEl = document.getElementById('gate') as HTMLElement;
const gateContinue = document.getElementById('gate-continue') as HTMLButtonElement;
const gateCancel = document.getElementById('gate-cancel') as HTMLButtonElement;

const registry: RegistryEntry[] = discoverTests();

let current: { module: TestModule; ctx: TestContext; entry: RegistryEntry } | null = null;
let runToken = 0;
let mediaCache: MediaItem[] = [];
let hudEnabled = false;
let hudTimer: number | undefined;
let gateResolve: ((ok: boolean) => void) | null = null;

function log(event: string, data?: unknown): void {
  console.log(`[host] ${event}`, data ?? '');
  api.log(event, data);
}

// --- synced / timed start (LAN sync, playlists) ---------------------------------------------------------------------------
// The test mounts behind a full-screen black cover. ctx.startAtMs (performance.now() ms) is set from the start-at wall time:
//  - at mount, from the provisional value carried by the prepare message (it equals the final value whenever every peer
//    was ready in time, which is the normal case), so tests that read ctx.startAtMs once at mount are right;
//  - updated on `start` (ctx.startAtMs is a plain property; tests that read it each frame or at their first frame see the
//    final value even when it moved).
// The cover comes off in the first rAF callback whose timestamp + frameMs/2 reaches the target; that timestamp is reported.
interface SyncState { runId: string; targetPerf: number; final: boolean; armed: boolean; readySent: boolean; slate?: StartAt['slate']; overlay?: StartAt['overlay']; trace: boolean }
let sync: SyncState | null = null;
let cover: HTMLDivElement | null = null;

/** t=0 of the step's own test: after the slate (countdown + frame counter) when the run has one. */
const testStartPerf = (s: SyncState): number => s.targetPerf + slateTotalMs(s.slate);

/** ~30 rAF frames: last rAF time (wall ms) and the frame period (span / count; the median when frames were dropped). */
async function probeFrames(n = 30): Promise<{ rafWallMs: number; frameMs: number } | null> {
  const ts: number[] = [];
  await new Promise<void>((res) => {
    const step = (t: number): void => { ts.push(t); if (ts.length >= n) res(); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
    setTimeout(res, 1500);
  });
  if (ts.length < 8) return null;
  const dts = ts.slice(1).map((t, i) => t - ts[i]);
  const med = median(dts);
  const span = (ts[ts.length - 1] - ts[0]) / (ts.length - 1);
  const frameMs = Math.abs(span - med) / med < 0.02 ? span : med;
  return { rafWallMs: performance.timeOrigin + ts[ts.length - 1], frameMs };
}

function beginSync(sa: StartAt, trace = false): void {
  unmountSlate();
  sync = {
    runId: sa.runId, targetPerf: sa.atWallMs - performance.timeOrigin, final: sa.final, armed: false, readySent: false, trace,
    ...(sa.slate ? { slate: sa.slate } : {}), ...(sa.overlay ? { overlay: sa.overlay } : {}),
  };
  applyOverlay(sa.overlay);
  if (!cover) {
    cover = document.createElement('div');
    cover.style.cssText = 'position:fixed;inset:0;z-index:15;background:#000';
    document.body.appendChild(cover);
  }
}

function endSync(): void {
  sync = null;
  unmountSlate();
  applyOverlay(undefined);
  cover?.remove();
  cover = null;
}

function armSync(): void {
  const s = sync;
  if (!s || s.armed) return;
  s.armed = true;
  void mountSlate(s);
  const dts: number[] = [];
  let last = -1;
  const loop = (t: number): void => {
    if (sync !== s) return; // superseded or stopped
    if (last >= 0) dts.push(t - last);
    last = t;
    if (dts.length > 120) dts.shift();
    const fallback = runDisplayHz > 0 ? 1000 / runDisplayHz : 1000 / 60;
    const frameMs = dts.length >= 8 ? median(dts) : fallback;
    if (t + frameMs / 2 >= s.targetPerf) {
      cover?.remove();
      cover = null;
      api.syncRevealed(s.runId, performance.timeOrigin + t, frameMs);
      return;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

// --- burned-in label (playlist overlay) ---------------------------------------------------------------------------------
// Plain white text on a 60 % black box in a corner: part of the page, so screen captures and `npm run shot` include it.
// It sits under the slate (z 11 < 12) and the cover (15), so the slate frames stay pure.
let overlayEl: HTMLDivElement | null = null;
let overlayClock: HTMLSpanElement | null = null;
let overlayLast = '';

function applyOverlay(o: StartAt['overlay'] | undefined): void {
  overlayEl?.remove();
  overlayEl = null;
  overlayClock = null;
  overlayLast = '';
  if (!o) return;
  const el = document.createElement('div');
  el.id = 'overlay-label';
  el.style.cssText = OVERLAY_CSS + cornerCss(o.corner);
  const text = document.createElement('span');
  text.textContent = o.text;
  el.append(text);
  if (o.showClock) {
    overlayClock = document.createElement('span');
    overlayClock.style.cssText = OVERLAY_CLOCK_CSS;
    overlayClock.textContent = fmtElapsed(0);
    el.append(overlayClock);
  }
  document.body.appendChild(el);
  overlayEl = el;
}

function tickOverlay(t: number): void {
  if (!overlayClock || !sync) return;
  const txt = fmtElapsed(t - testStartPerf(sync));
  if (txt !== overlayLast) { overlayLast = txt; overlayClock.textContent = txt; }
}

// --- slate layer: the sync-slate test mounted above the step's test --------------------------------------------------------
// The slate's t=0 is the shared start time; the step's own test starts after the slate (testStartPerf). QA runs
// (payload.trace) log how many frames the slate canvas was white: it must be exactly 2 when the flash is on.
let slateRun: { module: TestModule; el: HTMLDivElement; token: number } | null = null;
let slateToken = 0;
let lastPayload: RunTestPayload | null = null;

function unmountSlate(): void {
  slateToken++;
  const r = slateRun;
  slateRun = null;
  if (!r) return;
  try { r.module.unmount(); } catch (err) { log('slate-unmount-error', String(err)); }
  r.el.remove();
}

async function mountSlate(s: SyncState): Promise<void> {
  if (!s.slate || slateRun || !lastPayload) return;
  const token = ++slateToken;
  const el = document.createElement('div');
  el.id = 'slate-layer';
  el.style.cssText = 'position:fixed;inset:0;z-index:12;background:#000';
  document.body.appendChild(el);
  const module = createSyncSlate();
  const params = { ...defaultParams(slateManifest.params as never), ...slateParams(s.slate) };
  const ctx: TestContext = {
    display: buildDisplay(lastPayload.display.refreshRate, lastPayload.display.identity),
    params, media: () => '', mediaItems: () => [], hud: () => undefined, log, startAtMs: s.targetPerf,
  };
  slateRun = { module, el, token };
  try { await module.mount(el, ctx); } catch (err) {
    log('slate-error', String(err));
    if (slateRun?.token === token) unmountSlate();
    return;
  }
  if (slateToken !== token) return; // superseded while mounting
  const end = testStartPerf(s);
  const dts: number[] = [];
  let last = -1;
  const trace = { whiteFrames: 0, frames: 0, firstWhiteT: -1, lastWhiteT: -1 };
  const canvas = el.querySelector('canvas');
  const g = s.trace && canvas ? canvas.getContext('2d') : null;
  const loop = (t: number): void => {
    if (slateToken !== token || sync !== s) return;
    if (last >= 0) dts.push(t - last);
    last = t;
    if (dts.length > 60) dts.shift();
    if (g && canvas) {
      // Sampled after the slate's own frame callback (it registered first): the corner pixel is white only on flash frames.
      try {
        const px = g.getImageData(2, 2, 1, 1).data;
        trace.frames++;
        if (px[0] > 250 && px[1] > 250 && px[2] > 250) { trace.whiteFrames++; if (trace.firstWhiteT < 0) trace.firstWhiteT = t; trace.lastWhiteT = t; }
      } catch { /* tainted or lost context: no trace */ }
    }
    const frameMs = dts.length >= 8 ? median(dts) : (runDisplayHz > 0 ? 1000 / runDisplayHz : 1000 / 60);
    if (t + frameMs / 2 >= end) {
      if (g) log('slate-trace', { ...trace, frameMs: Number(frameMs.toFixed(3)), startAtMs: s.targetPerf, testStartMs: end, endedT: t });
      unmountSlate();
      return;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

// --- Quick check prompt ---------------------------------------------------------------------------------------------------
const promptEl = document.getElementById('prompt') as HTMLElement;
let prompt: QuickPrompt | null = null;
let promptSel = -1;

function renderPrompt(): void {
  const p = prompt;
  promptEl.hidden = !p;
  promptEl.replaceChildren();
  if (!p) return;
  const mk = (cls: string, text: string): HTMLDivElement => { const d = document.createElement('div'); d.className = cls; d.textContent = text; return d; };
  const key = (k: string): HTMLElement => { const el = document.createElement('kbd'); el.textContent = k; return el; };
  promptEl.append(mk('step', p.step), mk('q', p.question));
  if (p.hint) promptEl.append(mk('h', p.hint));
  if (p.options.length) {
    const opts = document.createElement('div');
    opts.className = 'opts';
    p.options.forEach((o, i) => {
      const el = document.createElement('div');
      el.className = 'opt' + (p.kind === 'rating' ? ' num' : '') + (p.kind === 'rating' && i === promptSel ? ' sel' : '');
      if (p.kind === 'yn') el.append(key(o.key.toUpperCase()), o.label); else el.textContent = o.label;
      opts.append(el);
    });
    promptEl.append(opts);
  }
  const hints: [string, string][] = p.kind === 'yn' ? [['Y', 'yes'], ['N', 'no'], ['S', 'skip']] : p.kind === 'rating' ? [['1 to 5', 'rate'], ['S', 'skip']] : [['S', 'skip']];
  if (p.canBack) hints.push(['Backspace', 'back']);
  hints.push(['Esc', 'end']);
  const keys = document.createElement('div');
  keys.className = 'keys';
  for (const [k, label] of hints) { const g = document.createElement('span'); g.append(key(k), label); keys.append(g); }
  promptEl.append(keys);
}

api.onTestPrompt((p) => { prompt = p; promptSel = -1; renderPrompt(); });

function answerPrompt(key: string): void {
  api.promptAnswer(key);
}

// --- display mode switch: "Keep this mode?" overlay (main drives the countdown; any answer goes back to main) ----------------
const modeOverlay = new ModeOverlay(document.body, (displayId, a) => api.modesAnswer(displayId, a));
api.onModePrompt((p) => modeOverlay.show(p));

// --- frame clock: one shared rAF callback for the live Hz meter and the timing harness ---------------------------
const CLOCK_DISCARD = 30;
const WARMUP_MS = 1000; // window-startup hitches land just after the first 30 frames
let clockT0 = -1;
let discarded = 0;
let warmupEndT = -1;
const liveWindow = new IntervalWindow(600);
let clock: FrameClock | null = null;
let clockFrames = 0;
let lastSendT = -1;
let runStartT = -1;
let runDisplayHz = 0;
let runWantsMotionHud = false;
let pacingWarned = false;
let timingRec: { dts: number[]; idx: number[]; n: number } | null = null;

// --- controller: polled from the same rAF callback (no extra timers); only the focused window receives gamepad data ---
let hintContext: () => HintContext = () => (current?.entry.manifest.category === 'media' ? 'media' : 'test');
/** The Android launcher / panel on top of the host: replaces the hint row context while no test runs here. */
export function setHintContext(fn: (() => HintContext) | null): void { hintContext = fn ?? (() => (current?.entry.manifest.category === 'media' ? 'media' : 'test')); padHints.refresh(); }

/** Receiver of controller frames while no test is mounted in this window (a launcher, or a test running on another screen). */
export interface IdlePadHandler { frame(f: PadFrame, t: number): void; sticksAsDirs(): boolean }
let idlePad: IdlePadHandler | null = null;
export function setIdlePadHandler(h: IdlePadHandler | null): void { idlePad = h; }

const pad = sharedPad();
const padHints = new PadHints(document.body, pad, () => hintContext(), {
  idleMs: 6000, pinned: () => hudEnabled, suppressed: () => shotMode,
});
let padLastT = -1;
let padHintT = 0;
let paramFocus = 0;
let rsX: RepeatState | null = null;
let rsY: RepeatState | null = null;
/** The last param the right stick changed (read by remoteAnalog so the phone's control panel can follow). */
let stickChanged: { key: string; value: unknown } | null = null;
pad.onChange(() => { if (pad.connected) padHints.nudge(performance.now()); });

/** Right stick in tests without their own analog handling: X moves between the params, Y changes the focused one. */
function adjustFocused(rx: number, ry: number, t: number): boolean {
  const specs = adjustable(current?.entry.manifest.params);
  if (!current || specs.length === 0) { rsX = rsY = null; return false; }
  const x = stepRepeat(rsX, rx, t); rsX = x.state;
  const y = stepRepeat(rsY, -ry, t); rsY = y.state; // stick up = increase
  if (x.steps !== 0) paramFocus = wrapIndex(paramFocus, x.steps, specs.length);
  paramFocus = Math.min(paramFocus, specs.length - 1);
  const spec = specs[paramFocus];
  if (y.steps !== 0) {
    const ctx = current.ctx;
    ctx.params[spec.key] = adjustParam(spec, ctx.params[spec.key], y.steps);
    if (suite) Object.assign(suite.params[current.entry.manifest.id] ?? {}, { [spec.key]: ctx.params[spec.key] });
    stickChanged = { key: spec.key, value: ctx.params[spec.key] };
    try { current.module.update?.(ctx.params); } catch (err) { log('update-error', String(err)); }
  }
  if (x.steps !== 0 || y.steps !== 0) { showHud(`${describeParam(spec, current.ctx.params[spec.key])}  (${paramFocus + 1}/${specs.length})`); return true; }
  return false;
}

/** Stick input for the mounted test: the module's own handling, else the right stick adjusts the focused param. */
function applyAnalog(a: Analog, dtSec: number, t: number): void {
  const mod = current?.module;
  if (modeOverlay.active || gateResolve !== null || prompt) { rsX = rsY = null; return; }
  let used = false;
  if (mod?.pad) { try { used = mod.pad({ ...a, dtSec }) === true; } catch (err) { log('pad-error', String(err)); } }
  if (!used) adjustFocused(a.rx, a.ry, t);
}

/** Controller input that arrives from elsewhere (the Android phone forwards it to the output page on the glasses). */
export function remoteHud(): void { toggleHud(); }
/** Returns the param the stick changed, if any (the phone's control panel shows the new value). */
export function remoteAnalog(a: Analog, dtSec: number, t: number): { key: string; value: unknown } | null {
  stickChanged = null;
  if (current) applyAnalog(a, dtSec, t);
  const c = stickChanged;
  stickChanged = null;
  return c;
}
export function remoteKey(key: string, code: string): void {
  const k = current?.module;
  if (!k?.key || gateResolve !== null) return;
  try { k.key(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true })); } catch (err) { log('pad-key-error', String(err)); }
}

function pollPad(t: number): void {
  if (!pad.connected) { padLastT = -1; padHints.setProgress(0); return; }
  const dtSec = padLastT < 0 ? 0 : Math.min(0.1, (t - padLastT) / 1000);
  padLastT = t;
  const mod = current?.module;
  const idleNow = !current && idlePad !== null;
  const f = pad.poll(t, { sticksAsDirs: idleNow ? idlePad!.sticksAsDirs() : !mod?.pad });
  padHints.setProgress(f.closeProgress);
  const a = f.analog;
  const moving = a.lx !== 0 || a.ly !== 0 || a.rx !== 0 || a.ry !== 0;
  if (f.actions.length > 0 || moving || f.closeProgress > 0) padHints.nudge(t);
  else if (t - padHintT > 250) { padHintT = t; padHints.refresh(t); }
  if (idleNow) { idlePad?.frame(f, t); return; }
  if (moving) applyAnalog(a, dtSec, t); else { rsX = rsY = null; }
  if (f.actions.length === 0) return;
  if (modeOverlay.active) { for (const m of modePromptPad(f.actions)) modeOverlay.answer(m); return; } // A keeps, B reverts; nothing else reaches the test
  let actions = f.actions;
  if (prompt && gateResolve === null) {
    const pr = promptPad(prompt, actions, promptSel);
    if (pr.sel !== promptSel) { promptSel = pr.sel; renderPrompt(); }
    for (const m of pr.answers) answerPrompt(m);
    actions = pr.rest;
  }
  for (const fx of testEffects(actions, gateResolve !== null)) {
    switch (fx.kind) {
      case 'gesture': dispatchGesture(fx.gesture); break;
      case 'close': api.closeTest(); break;
      case 'hud': toggleHud(); break;
      case 'menu': api.padNav(0); break;
      case 'view':
        // A suite steps through its views; any other test hands over to the panel's previous / next test.
        if (suite && suite.views.length > 1) void switchView({ delta: fx.delta }); else api.padNav(fx.delta);
        break;
      case 'key': {
        const k = current?.module;
        if (!k?.key) break;
        try { k.key(new KeyboardEvent('keydown', { key: fx.key, code: fx.code, bubbles: true, cancelable: true })); } catch (err) { log('pad-key-error', String(err)); }
        break;
      }
    }
  }
}

function onClockFrame(s: { frame: number; t: number; dt: number }): void {
  pollPad(s.t);
  tickOverlay(s.t);
  clockFrames++;
  if (clockT0 < 0) clockT0 = s.t;
  if (clockFrames <= CLOCK_DISCARD || s.t - clockT0 < WARMUP_MS) { discarded++; return; }
  if (warmupEndT < 0) warmupEndT = s.t;
  liveWindow.push(s.dt, s.frame);
  if (timingRec) { timingRec.dts.push(s.dt); timingRec.idx.push(s.frame); }
  if (lastSendT < 0) lastSendT = s.t;
  else if (s.t - lastSendT >= 1000) {
    lastSendT = s.t;
    const e = liveWindow.estimate();
    if (runStartT < 0) runStartT = s.t;
    const pm = s.t - runStartT >= 2000 ? pacingMismatch(e.hz, runDisplayHz) : null;
    if (e.hz > 0) api.reportHz({ hz: e.hz, periodMs: e.periodMs, jitterMs: e.jitterMs, missed: e.missed, samples: e.samples, ...(pm ? { pacingMismatch: pm } : {}) });
    if (pm && runWantsMotionHud && !pacingWarned && !shotMode) {
      pacingWarned = true;
      hudEl.textContent = pacingMessage(pm);
      hudEl.style.opacity = '1';
      window.clearTimeout(hudTimer);
      hudTimer = window.setTimeout(() => { hudEl.style.opacity = '0'; }, 10000);
    }
  }
}

function restartClock(): void {
  liveWindow.clear();
  clockFrames = 0;
  clockT0 = -1;
  discarded = 0;
  warmupEndT = -1;
  lastSendT = -1;
  runStartT = -1;
  pacingWarned = false;
  timingRec = null;
  if (!clock) clock = startFrameClock(onClockFrame);
}

function startTimingRun(seconds: number): void {
  timingRec = { dts: [], idx: [], n: 0 };
  window.setTimeout(() => {
    const rec = timingRec;
    timingRec = null;
    if (!rec) return;
    const e = estimateHz(rec.dts, rec.idx);
    api.timingDone({
      hz: e.hz, periodMs: e.periodMs, jitterMs: e.jitterMs, missed: e.missed, samples: e.samples,
      meanMs: e.meanMs, frames: rec.dts.length, warmupMs: WARMUP_MS, discardedIntervals: discarded, missedEvents: e.missedEvents.slice(0, 200),
    });
  }, seconds * 1000);
}

function toggleHud(): void {
  if (gateResolve) return;
  hudEnabled = !hudEnabled;
  if (hudEnabled) showHud(hudEl.textContent || 'HUD on');
  else hudEl.style.opacity = '0';
  padHints.refresh();
}

function showHud(text: string): void {
  hudEl.textContent = text;
  if (!hudEnabled) return;
  hudEl.style.opacity = '1';
  window.clearTimeout(hudTimer);
  hudTimer = window.setTimeout(() => { hudEl.style.opacity = '0'; }, 3000);
}

function gamut(): string {
  if (matchMedia('(color-gamut: rec2020)').matches) return 'rec2020';
  if (matchMedia('(color-gamut: p3)').matches) return 'p3';
  return 'srgb';
}

function buildDisplay(hz: number, identity?: DisplayInfo['identity']): DisplayInfo {
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: window.devicePixelRatio,
    hz,
    hdr: matchMedia('(dynamic-range: high)').matches,
    gamut: gamut(),
    ...(identity ? { identity } : {}),
  };
}

async function unmountCurrent(): Promise<void> {
  const cur = current;
  current = null;
  if (cur) {
    try { cur.module.unmount(); } catch (err) { log('unmount-error', String(err)); }
  }
  stage.replaceChildren();
  timingRec = null;
}

/** Photosensitivity gate: resolves true on Enter or a tap on the continue button, false on Esc / cancel. Swipes never pass it. */
function flashGate(): Promise<boolean> {
  gateEl.hidden = false;
  return new Promise((resolve) => { gateResolve = resolve; });
}

function resolveGate(ok: boolean): void {
  if (!gateResolve) return;
  const r = gateResolve;
  gateResolve = null;
  gateEl.hidden = true;
  r(ok);
}

function nextFrames(n: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(n);
  });
}

/** Suite state: the views, which one is active, and every view's parameters (kept while switching). */
interface SuiteRun { entry: RegistryEntry; views: RegistryEntry[]; index: number; params: Record<string, Record<string, unknown>>; payload: RunTestPayload }
let suite: SuiteRun | null = null;

/** Mount one test (or one suite view). */
type MountResult = 'ok' | 'gate-cancelled' | 'refused' | 'failed' | 'superseded';
async function mountEntry(entry: RegistryEntry, params: Record<string, unknown>, p: RunTestPayload, token: number): Promise<MountResult> {
  const auto = p.shot ?? p.timing;
  if (entry.manifest.needs?.includes('flash')) {
    if (auto) {
      // Shot / timing mode only: explicit --accept-flash pre-accepts the gate; otherwise fail fast.
      if (!auto.acceptFlash) { log('shot-flash-refused', entry.manifest.id); return 'refused'; }
    } else {
      const ok = await flashGate();
      if (token !== runToken) return 'superseded';
      if (!ok) return 'gate-cancelled';
    }
  }
  // Pack items come over IPC at run time (not inside every message); an unavailable pack just means no items.
  try { mediaCache = await api.mediaItems(); } catch { mediaCache = []; }
  try {
    const module = await entry.load();
    if (token !== runToken) return 'superseded';
    const ctx: TestContext = {
      display: buildDisplay(p.display.refreshRate, p.display.identity),
      params: { ...defaultParams(entry.manifest.params), ...params },
      media: (id) => mediaUrl(mediaCache, id),
      mediaItems: (f) => filterMedia(mediaCache, f),
      hud: showHud,
      log,
      ...(sync ? { startAtMs: testStartPerf(sync) } : {}),
    };
    current = { module, ctx, entry };
    paramFocus = 0;
    await module.mount(stage, ctx);
    log('mounted', { id: entry.manifest.id, display: ctx.display });
    runDisplayHz = p.display.refreshRate;
    lastPayload = p;
    runWantsMotionHud = !!entry.manifest.needs?.includes('motion');
    restartClock();
    await nextFrames(2);
    api.testRendered();
    if (sync && !sync.readySent) {
      sync.readySent = true;
      if (sync.final) api.syncReady(sync.runId);
      else { const fr = await probeFrames(); api.syncReady(sync.runId, fr?.rafWallMs, fr?.frameMs); }
      if (sync.final) armSync(); // local timed start: the time is already known
    }
    if (p.timing) startTimingRun(p.timing.seconds);
    showFirstOpenHint();
    return 'ok';
  } catch (err) {
    log('mount-error', String(err));
    showError(`Test failed: ${String(err)}`);
    return 'failed';
  }
}

async function runTest(p: RunTestPayload): Promise<void> {
  const token = ++runToken;
  await unmountCurrent();
  resolveGate(false);
  suite = null;
  lastPayload = p;
  if (p.startAt) beginSync(p.startAt, !!(p.trace || p.shot)); else endSync();
  // A flash-gated test never reveals before the gate is accepted: it stays behind the gate (z-index above the cover).

  const entry = registry.find((e) => e.manifest.id === p.testId);
  if (!entry) {
    log('unknown-test', p.testId);
    showError(`Unknown test: ${p.testId}`);
    return;
  }
  shotMode = !!(p.shot || p.timing);

  if (isSuite(entry)) {
    const views = (entry.manifest.views ?? []).map((id) => registry.find((e) => e.manifest.id === id)).filter((e): e is RegistryEntry => !!e);
    if (views.length === 0) { log('unknown-test', `${p.testId} (no views)`); showError(`Suite has no views: ${p.testId}`); return; }
    let index = p.view ? views.findIndex((v) => v.manifest.id === p.view) : 0;
    if (index < 0) { log('unknown-view', p.view); index = 0; }
    const params: Record<string, Record<string, unknown>> = {};
    for (const v of views) params[v.manifest.id] = { ...defaultParams(v.manifest.params), ...(p.viewParams?.[v.manifest.id] ?? {}) };
    // The panel's `params` are the active view's current values.
    params[views[index].manifest.id] = { ...params[views[index].manifest.id], ...p.params };
    suite = { entry, views, index, params, payload: p };
    const r = await mountEntry(views[index], params[views[index].manifest.id], p, token);
    if (r === 'gate-cancelled') api.closeTest();
    if (r === 'ok') api.viewChanged(entry.manifest.id, views[index].manifest.id);
    return;
  }

  suite = null;
  const r = await mountEntry(entry, p.params, p, token);
  if (r === 'gate-cancelled') api.closeTest();
}

/** Switch the active view of the running suite (Tab / Shift+Tab, controller LB/RB, or the panel's tabs). */
async function switchView(target: number | { delta: number }): Promise<void> {
  const s = suite;
  if (!s || s.views.length < 2) return;
  const next = typeof target === 'number' ? target : (s.index + target.delta + s.views.length) % s.views.length;
  if (next === s.index || next < 0 || next >= s.views.length) return;
  const token = ++runToken;
  const prev = s.index;
  await unmountCurrent();
  resolveGate(false);
  s.index = next;
  const view = s.views[next];
  const r = await mountEntry(view, s.params[view.manifest.id], s.payload, token);
  if (token !== runToken || r === 'superseded') return; // superseded by another switch or a new run
  if (r !== 'ok') {
    // Gate cancelled (or the view failed): go back to the view we came from; never leave a blank stage.
    if (prev !== next && !shotMode) { s.index = prev; const pv = s.views[prev]; await mountEntry(pv, s.params[pv.manifest.id], s.payload, ++runToken); api.viewChanged(s.entry.manifest.id, pv.manifest.id); }
    return;
  }
  api.viewChanged(s.entry.manifest.id, view.manifest.id);
  if (!shotMode) showHud(`View: ${view.manifest.title}`); // HUD only (visible when the HUD is on), never burned into the pattern
}

function showError(msg: string): void {
  const d = document.createElement('div');
  d.className = 'err';
  d.textContent = msg;
  stage.replaceChildren(d);
}

api.onRunTest((p) => { void runTest(p); });

api.onSyncStart((s) => {
  if (!sync || sync.runId !== s.runId) return;
  sync.targetPerf = s.atWallMs - performance.timeOrigin;
  sync.final = true;
  if (current) current.ctx.startAtMs = testStartPerf(sync);
  armSync();
});

// Browser client only (the Electron main process closes the window instead).
api.onSyncStop(() => {
  runToken++;
  suite = null;
  resolveGate(false);
  endSync();
  void unmountCurrent();
});

api.onSetView((id) => {
  const i = suite ? suite.views.findIndex((v) => v.manifest.id === id) : -1;
  if (i >= 0) void switchView(i);
});

api.onParams((params) => {
  if (!current) return;
  if (suite) Object.assign(suite.params[current.entry.manifest.id] ?? {}, params);
  Object.assign(current.ctx.params, params);
  try { current.module.update?.(current.ctx.params); } catch (err) { log('update-error', String(err)); }
});

window.addEventListener('keydown', (e) => {
  if (modeOverlay.active) {
    e.preventDefault();
    const a = modePromptKey(e.key);
    if (a) modeOverlay.answer(a);
    return;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    api.closeTest();
    return;
  }
  if (gateResolve) {
    if (e.key === 'Enter') { e.preventDefault(); resolveGate(true); }
    return;
  }
  if (e.key === 'Tab' && suite) {
    e.preventDefault();
    void switchView({ delta: e.shiftKey ? -1 : 1 });
    return;
  }
  if (prompt && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const k = promptKey(prompt, e.key, promptSel);
    if (k) { e.preventDefault(); answerPrompt(k); return; }
  }
  if (current?.module.key?.(e)) {
    e.preventDefault();
    return;
  }
  if (e.key === 'h' || e.key === 'H') toggleHud();
});

window.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('resize', () => {
  if (current) log('resize', { w: window.innerWidth, h: window.innerHeight });
});

restartClock(); // the shared rAF clock runs from the start (controller polling needs it before a test mounts)
api.hostReady();

// --- touch / swipe ---------------------------------------------------------------------------------------------

gateContinue.addEventListener('click', () => resolveGate(true));
gateCancel.addEventListener('click', () => { resolveGate(false); api.closeTest(); });

let hintShown = false;
let shotMode = false;
let hintOn = false;
function hideHint(): void {
  if (!hintOn) return;
  hintOn = false;
  window.clearTimeout(hudTimer);
  hudEl.style.opacity = '0';
  hudEl.textContent = '';
}
/** One-off touch hint; never in shot mode; dismissed on first input or after 4 s. */
function showFirstOpenHint(): void {
  if (hintShown || shotMode) return;
  hintShown = true;
  hintOn = true;
  hudEl.textContent = 'Touch: swipe to change, long-press with two fingers (0.8 s) to close the test. Esc also closes.';
  hudEl.style.opacity = '1';
  window.clearTimeout(hudTimer);
  hudTimer = window.setTimeout(hideHint, 4000);
}
for (const ev of ['keydown', 'pointerdown'] as const) window.addEventListener(ev, hideHint, true);

/** Deliver a gesture to the active test: module.gesture first, then a synthesised key for module.key. */
function dispatchGesture(g: Gesture): void {
  hideHint();
  if (gateResolve || !current) return; // swipes and taps never pass the flash gate
  const mod = current.module;
  let handled = false;
  try { handled = mod.gesture?.(g) === true; } catch (err) { log('gesture-error', String(err)); }
  if (handled) return;
  const k = gestureToKey(g);
  if (!k || !mod.key) return;
  try {
    mod.key(new KeyboardEvent('keydown', { key: k.key, code: k.code, bubbles: true, cancelable: true }));
  } catch (err) { log('gesture-key-error', String(err)); }
}

function onRecognized(g: RecognizedGesture): void {
  if (g === 'two-finger-hold') { api.closeTest(); return; }
  dispatchGesture(g);
}

const recognizer = new GestureRecognizer({ shortSide: () => Math.min(window.innerWidth, window.innerHeight) }, onRecognized);
let tickTimer: number | undefined;
const stopTick = () => { if (tickTimer !== undefined && !recognizer.active) { window.clearInterval(tickTimer); tickTimer = undefined; } };

stage.style.touchAction = 'none';
document.body.style.touchAction = 'none';

window.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if ((e.target as HTMLElement | null)?.closest('button')) return; // gate buttons handle themselves
  recognizer.pointerDown(e.pointerId, e.clientX, e.clientY, e.timeStamp);
  if (tickTimer === undefined) tickTimer = window.setInterval(() => { recognizer.tick(performance.now()); stopTick(); }, 40);
});
window.addEventListener('pointermove', (e) => recognizer.pointerMove(e.pointerId, e.clientX, e.clientY));
window.addEventListener('pointerup', (e) => { recognizer.pointerUp(e.pointerId, e.clientX, e.clientY, e.timeStamp); stopTick(); });
window.addEventListener('pointercancel', (e) => { recognizer.pointerCancel(e.pointerId); stopTick(); });

api.onGesture((g) => dispatchGesture(g));
