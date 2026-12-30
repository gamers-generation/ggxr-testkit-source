// SPDX-License-Identifier: GPL-3.0-only
// Android shim: a standalone version of the browser-client shim (web/shim.ts). Same idea: implement the part of the
// `ggxr` API that core/runner/host.ts needs, but driven by the on-device launcher instead of a LAN host.
// - run/stop come from the launcher (mobile/src/main.ts), not a WebSocket.
// - media items come from the small public subset bundled in the APK (www/media/public, see scripts/android-media.mjs)
//   plus the public media pack when the user downloaded it (mobile/src/dist.ts), plus "My media": the user's files copied into the app's private storage (mobile/src/my-media.ts), never uploaded.
// - score:* events are filed into a localStorage scorecard (mobile/src/scores.ts).
// Electron-only parts of the API (EDID, display picker, desktop pack manager, LAN host) are absent: calls are no-ops.
import type { DisplayDescriptor, GgxrApi, HzReport, RunTestPayload } from '../../app/shared';
import type { Gesture, MediaItem } from '../../core/types';
import type { SwapBlock } from '../../app/swap-logic';
import { setMediaBase } from '../../core/runner/media';
import { installNativePad } from './nativepad';
import { savedMyMedia } from './my-media-store';
import { mergeMedia, savedPack } from './pack-store';

type Cb<T> = (v: T) => void;

export interface ShimState {
  running: boolean;
  testId: string | null;
  hz: number;
}

const sets = {
  run: new Set<Cb<RunTestPayload>>(),
  params: new Set<Cb<Record<string, unknown>>>(),
  view: new Set<Cb<string>>(),
  gesture: new Set<Cb<never>>(),
  stop: new Set<() => void>(),
};
const swapListeners = new Set<() => void>();
const busyListeners = new Set<Cb<SwapBlock | null>>();
/** Swap displays asked for by the controller in a test on this screen. */
export function onSwapRequest(cb: () => void): () => void { swapListeners.add(cb); return () => { swapListeners.delete(cb); }; }
export function onTestBusy(cb: Cb<SwapBlock | null>): () => void { busyListeners.add(cb); return () => { busyListeners.delete(cb); }; }
const padNavListeners = new Set<Cb<-1 | 0 | 1>>();
export function onPadNav(cb: Cb<-1 | 0 | 1>): () => void { padNavListeners.add(cb); return () => { padNavListeners.delete(cb); }; }
const stateListeners = new Set<Cb<ShimState>>();
const logListeners = new Set<(event: string, data: unknown, testId: string | null) => void>();
const viewListeners = new Set<(suite: string, view: string) => void>();
let state: ShimState = { running: false, testId: null, hz: 0 };
let hostIsReady = false;
let pendingRun: RunTestPayload | null = null;

let bundled: MediaItem[] | null = null;
let display: () => DisplayDescriptor = defaultDescriptor;

function set(p: Partial<ShimState>): void {
  state = { ...state, ...p };
  for (const l of stateListeners) l(state);
}

export function onShimState(cb: Cb<ShimState>): () => void { stateListeners.add(cb); cb(state); return () => { stateListeners.delete(cb); }; }
/** Every ctx.log() event of the running test (the scorecard listens here). */
export function onTestLog(cb: (event: string, data: unknown, testId: string | null) => void): () => void { logListeners.add(cb); return () => { logListeners.delete(cb); }; }
export const shimState = (): ShimState => state;

export function defaultDescriptor(): DisplayDescriptor {
  const dpr = window.devicePixelRatio || 1;
  return {
    id: 0, label: 'This device', bounds: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
    pixels: { width: Math.round(window.innerWidth * dpr), height: Math.round(window.innerHeight * dpr) },
    scaleFactor: dpr, refreshRate: Math.round(state.hz) || 0, colorDepth: screen.colorDepth, internal: true, primary: true, rotation: 0,
  };
}
/** The launcher swaps in a descriptor that knows the real refresh rate (from the DisplayModes plugin). */
export function setDisplayProvider(fn: () => DisplayDescriptor): void { display = fn; }

/** Start a test (or suite) full screen. */
export function runTest(testId: string, params: Record<string, unknown> = {}, view?: string, extra: Pick<RunTestPayload, 'viewParams' | 'resume'> = {}): void {
  const payload: RunTestPayload = { testId, params, display: display(), ...(view ? { view } : {}), ...extra };
  set({ running: true, testId });
  if (!hostIsReady) { pendingRun = payload; return; }
  for (const f of sets.run) f(payload);
}

/** Stop the running test and return to the launcher. */
export function stopTest(): void {
  if (!state.running) return;
  for (const f of sets.stop) f();
  set({ running: false, testId: null });
}

export function setParams(params: Record<string, unknown>): void { for (const f of sets.params) f(params); }
/** Suite: switch the running suite to this view (the host ignores unknown ids). */
export function setView(view: string): void { for (const f of sets.view) f(view); }
/** Deliver a gesture to the running test (swipe-left = next, swipe-right = previous, by the TestModule convention). */
export function sendGesture(g: Gesture): void { for (const f of sets.gesture) f(g as never); }
/** Suite view changes reported by the test host. */
export function onViewChanged(cb: (suite: string, view: string) => void): () => void { viewListeners.add(cb); return () => { viewListeners.delete(cb); }; }

// ---- media -----------------------------------------------------------------------------------------------------------

const MEDIA_ROOT = (): string => `${location.origin}/media`;

/** The bundled subset (written by scripts/android-media.mjs). Files are rewritten to absolute URLs, like the browser client. */
async function loadBundled(): Promise<MediaItem[]> {
  if (bundled) return bundled;
  try {
    const r = await fetch('./media/public/manifest.json');
    if (!r.ok) throw new Error(String(r.status));
    const m = (await r.json()) as { items?: MediaItem[] };
    bundled = (m.items ?? []).map((it) => ({ ...it, variants: it.variants.map((v) => ({ ...v, file: `${MEDIA_ROOT()}/public/${v.file}` })) }));
  } catch {
    bundled = [];
  }
  return bundled;
}

/** The app's own small set, plus the public media pack when it was downloaded. */
export async function publicMedia(): Promise<MediaItem[]> { return mergeMedia(savedPack(), await loadBundled()); }
/** Saved by the launcher and read fresh each time, so the external display's page (same origin) sees it too. */
export const ownMedia = (): MediaItem[] => savedMyMedia();

// ---- the API object --------------------------------------------------------------------------------------------------

const noop = (): void => undefined;
const partial: Partial<GgxrApi> = {
  flavor: 'public',
  platform: 'android',
  onRunTest: (cb) => { sets.run.add(cb); return () => { sets.run.delete(cb); }; },
  onParams: (cb) => { sets.params.add(cb); return () => { sets.params.delete(cb); }; },
  onSetView: (cb) => { sets.view.add(cb); return () => { sets.view.delete(cb); }; },
  onGesture: (cb) => { sets.gesture.add(cb as Cb<never>); return () => { sets.gesture.delete(cb as Cb<never>); }; },
  // The host unmounts on this (the browser-client path), so stopTest() reuses it.
  onSyncStop: (cb) => { sets.stop.add(cb); return () => { sets.stop.delete(cb); }; },
  onSyncStart: () => noop,
  hostReady: () => {
    hostIsReady = true;
    const p = pendingRun;
    pendingRun = null;
    if (p) for (const f of sets.run) f(p);
  },
  testRendered: noop,
  log: (event, data) => { for (const l of logListeners) l(event, data, state.testId); },
  reportHz: (r: HzReport) => { if (Math.abs(r.hz - state.hz) >= 0.5) set({ hz: Math.round(r.hz * 10) / 10 }); },
  timingDone: noop,
  viewChanged: (suite, view) => { for (const l of viewListeners) l(suite, view); },
  // Controller in a test on this screen: -1 / +1 = previous / next test, 0 = back to the launcher's test list.
  padNav: (delta) => { for (const f of padNavListeners) f(delta); },
  closeTest: () => stopTest(),
  mediaItems: async () => [...(await publicMedia()), ...ownMedia()],
  syncReady: noop,
  syncRevealed: noop,
  getDisplayInfo: async () => display(),
  listDisplays: async () => [display()],
  defaultDisplayId: async () => 0,
  // The launcher (or, on the output page, the phone) decides and moves the test; see swap.ts.
  swap: {
    request: async () => { for (const f of swapListeners) f(); return { block: null }; },
    report: noop,
    reportTest: (b) => { for (const f of busyListeners) f(b); },
    onStatus: () => noop,
    onMoved: () => noop,
    onDisplayMoved: () => noop,
    onNotice: () => noop,
  },
};

/** Installs window.ggxr. Runs when this module evaluates, so it is in place before core/runner/host.ts (main.ts imports this first). */
function installShim(): void {
  setMediaBase(MEDIA_ROOT());
  window.ggxr = new Proxy(partial as GgxrApi, {
    get(t, k: string) {
      if (k in t) return (t as unknown as Record<string, unknown>)[k];
      // Everything else is Electron-only: calls are no-ops, subscriptions never fire.
      return k.startsWith('on') ? () => noop : noop;
    },
  });
}

installShim();
// Controllers whose input reaches the app only as native key / motion events (Android handhelds, some BT pads).
installNativePad();
