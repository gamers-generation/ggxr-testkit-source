// SPDX-License-Identifier: GPL-3.0-only
// Browser client shim: implements the part of the `ggxr` API that core/runner/host.ts needs, over the LAN WebSocket.
// Media URLs resolve to http://<host>/media/... (served by the host's LAN server). Electron-only info is absent.
import type { DisplayDescriptor, GgxrApi, RunTestPayload } from '../app/shared';
import type { ClockEstimate, MediaItem } from '../core/types';
import { ClockSyncer, hostToLocal, localToHost, wallMs } from '../core/runner/syncclock';
import { setMediaBase } from '../core/runner/media';
import { appInfo } from '../app/lan/compat';
import { encode, parseMessage, PROTOCOL_VERSION, WS_PATH, type HostToPeer } from '../app/lan/protocol';

export interface ShimStatus {
  state: 'connecting' | 'connected' | 'closed' | 'unauthorized';
  hostName: string;
  offsetMs: number | null;
  rttMs: number | null;
  spreadMs: number | null;
  hz: number;
  running: boolean;
  detail: string;
}

type Cb<T> = (v: T) => void;
const sets = {
  run: new Set<Cb<RunTestPayload>>(),
  params: new Set<Cb<Record<string, unknown>>>(),
  gesture: new Set<Cb<never>>(),
  view: new Set<Cb<string>>(),
  start: new Set<Cb<{ runId: string; atWallMs: number }>>(),
  stop: new Set<() => void>(),
};
const listeners = new Set<Cb<ShimStatus>>();
let status: ShimStatus = { state: 'connecting', hostName: '', offsetMs: null, rttMs: null, spreadMs: null, hz: 0, running: false, detail: '' };
let ws: WebSocket | null = null;
let syncer: ClockSyncer | null = null;
let clock: ClockEstimate | null = null;
let hostIsReady = false;
let pending: HostToPeer[] = [];
let retry: ReturnType<typeof setTimeout> | undefined;
let itemsCache: { at: number; items: MediaItem[] } | null = null;

function set(p: Partial<ShimStatus>): void {
  status = { ...status, ...p };
  for (const l of listeners) l(status);
}
export function onShimStatus(cb: Cb<ShimStatus>): void { listeners.add(cb); cb(status); }
const offset = (): number => clock?.offsetMs ?? 0;
function send(m: Parameters<typeof encode>[0]): void { if (ws && ws.readyState === WebSocket.OPEN) ws.send(encode(m)); }

function displayDescriptor(): DisplayDescriptor {
  const dpr = window.devicePixelRatio || 1;
  return {
    id: 0, label: 'Browser client', bounds: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
    pixels: { width: Math.round(window.innerWidth * dpr), height: Math.round(window.innerHeight * dpr) },
    scaleFactor: dpr, refreshRate: Math.round(status.hz) || 0, colorDepth: screen.colorDepth, internal: false, primary: true, rotation: 0,
  };
}

function deliver(m: HostToPeer): void {
  switch (m.t) {
    case 'prepare': {
      const payload: RunTestPayload = {
        testId: m.run.testId, params: m.run.params, display: displayDescriptor(), ...(m.run.view ? { view: m.run.view } : {}),
        startAt: {
          runId: m.run.runId, atWallMs: hostToLocal(m.provisionalHostWallMs, offset()), final: false,
          ...(m.run.slate ? { slate: m.run.slate } : {}), ...(m.run.overlay ? { overlay: m.run.overlay } : {}),
        },
      };
      set({ running: true });
      for (const f of sets.run) f(payload);
      break;
    }
    case 'start': for (const f of sets.start) f({ runId: m.runId, atWallMs: hostToLocal(m.atHostWallMs, offset()) }); break;
    case 'stop': set({ running: false }); for (const f of sets.stop) f(); break;
    case 'view': for (const f of sets.view) f(m.view); break;
    case 'params': for (const f of sets.params) f(m.params); break;
    case 'gesture': for (const f of sets.gesture) f(m.gesture as never); break;
    default: break;
  }
}

function deviceName(): string {
  const m = /\(([^)]+)\)/.exec(navigator.userAgent);
  return `Browser (${(m ? m[1] : 'unknown').split(';').slice(0, 2).join(',').trim()})`.slice(0, 60);
}

function connect(): void {
  clearTimeout(retry);
  set({ state: 'connecting', detail: '' });
  const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${WS_PATH}`);
  ws = sock;
  sock.onopen = () => {
    send({
      t: 'hello', v: PROTOCOL_VERSION, name: deviceName(), role: 'browser-client',
      caps: ['canvas', 'video', 'audio', 'fullscreen', ...('wakeLock' in navigator ? ['wakelock'] : [])],
      display: { w: Math.round(screen.width), h: Math.round(screen.height), hz: 0, dpr: window.devicePixelRatio || 1 },
      ...appInfo(),
    });
  };
  sock.onmessage = (ev) => {
    if (typeof ev.data !== 'string') return;
    const m = parseMessage(ev.data) as HostToPeer | null;
    if (!m) return;
    if (m.t === 'welcome') {
      (window.ggxr as unknown as { flavor: string }).flavor = m.flavor;
      set({ state: 'connected', hostName: m.hostName });
      syncer?.stop();
      syncer = new ClockSyncer({
        wall: wallMs,
        ping: (t0) => send({ t: 'ping', t0 }),
        onEstimate: (e, done) => {
          clock = e;
          set({ offsetMs: e.offsetMs, rttMs: e.rttMs, spreadMs: e.spreadMs });
          if (done) send({ t: 'clock', offsetMs: e.offsetMs, rttMs: e.rttMs, spreadMs: e.spreadMs, samples: e.samples });
        },
      });
      syncer.start();
    } else if (m.t === 'pong') syncer?.onPong(m.t0, m.t1, m.t2);
    else if (!hostIsReady && (m.t === 'prepare' || m.t === 'start')) pending.push(m);
    else deliver(m);
  };
  sock.onclose = (ev) => {
    syncer?.stop();
    syncer = null;
    if (ws === sock) ws = null;
    if (ev.code === 4401 || ev.code === 4429) {
      set({ state: 'unauthorized', detail: ev.code === 4429 ? 'Too many wrong PINs. Wait a minute.' : 'Not paired. Open the pairing link or QR code from the HPDL app again.' });
      return;
    }
    set({ state: 'closed', detail: 'Disconnected. Retrying...' });
    retry = setTimeout(connect, 2000);
  };
  sock.onerror = () => { /* onclose follows */ };
}

async function mediaItems(): Promise<MediaItem[]> {
  if (itemsCache && Date.now() - itemsCache.at < 10_000) return itemsCache.items;
  try {
    const r = await fetch('/api/media-items', { credentials: 'same-origin' });
    if (!r.ok) return [];
    const items = (await r.json()) as MediaItem[];
    itemsCache = { at: Date.now(), items };
    return items;
  } catch { return []; }
}

function stopLocal(): void {
  set({ running: false });
  for (const f of sets.stop) f();
}

const noop = (): void => undefined;
const partial: Partial<GgxrApi> = {
  flavor: 'public',
  // Swap displays is the desktop app's (and Android's) own; this client has one screen.
  swap: undefined,
  onRunTest: (cb) => { sets.run.add(cb); return () => { sets.run.delete(cb); }; },
  onParams: (cb) => { sets.params.add(cb); return () => { sets.params.delete(cb); }; },
  onSetView: (cb) => { sets.view.add(cb); return () => { sets.view.delete(cb); }; },
  onGesture: (cb) => { sets.gesture.add(cb as Cb<never>); return () => { sets.gesture.delete(cb as Cb<never>); }; },
  onSyncStart: (cb) => { sets.start.add(cb); return () => { sets.start.delete(cb); }; },
  onSyncStop: (cb) => { sets.stop.add(cb); return () => { sets.stop.delete(cb); }; },
  hostReady: () => {
    hostIsReady = true;
    const q = pending;
    pending = [];
    for (const m of q) deliver(m);
  },
  testRendered: noop,
  log: noop,
  reportHz: (r) => { if (Math.abs(r.hz - status.hz) >= 1) set({ hz: Math.round(r.hz) }); },
  timingDone: noop,
  viewChanged: noop,
  padNav: noop,
  closeTest: stopLocal,
  mediaItems,
  syncReady: (runId) => send({ t: 'ready', runId }),
  syncRevealed: (runId, wall, frameMs) => send({ t: 'started', runId, revealWallMs: localToHost(wall, offset()), frameMs }),
  getDisplayInfo: async () => displayDescriptor(),
};

// Everything else of the API is absent in a browser: calls are no-ops and subscriptions never fire.
window.ggxr = new Proxy(partial as GgxrApi, {
  get(t, k: string) {
    if (k in t) return (t as unknown as Record<string, unknown>)[k];
    return k.startsWith('on') ? () => noop : noop;
  },
});

export function startShim(): void {
  setMediaBase(`${location.origin}/media`);
  connect();
}
export function stopRunLocal(): void { stopLocal(); }
