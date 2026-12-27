// SPDX-License-Identifier: GPL-3.0-only
// LAN sync wire protocol (P4). JSON text frames over WebSocket, discriminated by `t`, versioned by `v`.
// Everything received is validated by parseMessage(); nothing else is trusted. No electron/node imports: usable by the
// browser client and the phone remote too.
import type { Gesture, SyncRun } from '../../core/types';
import { normalizeFlavor } from '../../core/flavor';

export const PROTOCOL_VERSION = 1;
export const DEFAULT_PORT = 47820;
export const WS_PATH = '/ws';

export type PeerRole = 'app-client' | 'browser-client' | 'remote';
export const PEER_ROLES: readonly PeerRole[] = ['app-client', 'browser-client', 'remote'];
export const GESTURE_NAMES: readonly Gesture[] = ['swipe-left', 'swipe-right', 'swipe-up', 'swipe-down', 'tap', 'long-press'];

export interface PeerDisplay { w: number; h: number; hz: number; dpr: number }

/** What the panel publishes for the phone remote (the panel builder fills it). */
export interface RemoteState {
  tests: { id: string; title: string; group: string }[];
  current?: { testId: string; title: string; view?: string; views?: { id: string; title: string }[] };
  playlist?: { title: string; step: number; steps: number; running: boolean; remainingSec?: number };
  quick?: { question: string; options: { key: string; label: string }[] };
  /** Swap displays: possible now, or why not. */
  swap?: { ok: boolean; reason?: string };
}

/** Remote commands the phone can send. The main process handles gesture / closeTest / setView / padNav / swap-displays itself; the rest
 *  is forwarded to the panel (`open`, `playlist-start`, `playlist-stop`, `playlist-next`, `quick-answer`). */
export const REMOTE_CMDS = ['open', 'closeTest', 'setView', 'padNav', 'gesture', 'playlist-start', 'playlist-stop', 'playlist-next', 'quick-answer', 'swap-displays'] as const;
export type RemoteCmd = (typeof REMOTE_CMDS)[number];

// ---- messages sent by a peer to the host ----
/** `app` (version) and `ids` (test ids it can open) were added in 0.2.0; 0.1.3 ignores them and sends neither. */
export interface AppInfo { app?: string; ids?: string[] }
export interface HelloMsg extends AppInfo { t: 'hello'; v: number; pin?: string; token?: string; name: string; role: PeerRole; caps: string[]; display?: PeerDisplay }
export interface PingMsg { t: 'ping'; t0: number }
/** The peer reports its own estimate of (host clock - its clock) so the host can list it. */
export interface ClockMsg { t: 'clock'; offsetMs: number; rttMs: number; spreadMs: number; samples: number }
export interface ReadyMsg { t: 'ready'; runId: string }
export interface StartedMsg { t: 'started'; runId: string; revealWallMs: number; frameMs: number }
export interface FailedMsg { t: 'failed'; runId: string; error: string }
export interface RemoteMsg { t: 'remote'; cmd: string; args?: Record<string, unknown> }

// ---- messages sent by the host to a peer ----
export interface WelcomeMsg extends AppInfo { t: 'welcome'; v: number; peerId: string; hostName: string; flavor: 'local' | 'public' }
export interface PongMsg { t: 'pong'; t0: number; t1: number; t2: number }
export interface PrepareMsg { t: 'prepare'; run: SyncRun; provisionalHostWallMs: number }
export interface StartMsg { t: 'start'; runId: string; atHostWallMs: number }
export interface StopMsg { t: 'stop'; runId?: string }
export interface StateMsg { t: 'state'; state: RemoteState }
export interface ErrorMsg { t: 'error'; code: string; message: string }

// ---- both directions (a remote sends them to the host; the host relays them to synced peers) ----
export interface ViewMsg { t: 'view'; view: string }
export interface ParamsMsg { t: 'params'; params: Record<string, unknown> }
export interface GestureMsg { t: 'gesture'; gesture: Gesture }

export type PeerToHost = HelloMsg | PingMsg | ClockMsg | ReadyMsg | StartedMsg | FailedMsg | RemoteMsg | ViewMsg | ParamsMsg | GestureMsg;
export type HostToPeer = WelcomeMsg | PongMsg | PrepareMsg | StartMsg | StopMsg | StateMsg | ErrorMsg | ViewMsg | ParamsMsg | GestureMsg;
export type Msg = PeerToHost | HostToPeer;

const MAX_STR = 400;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown, max = MAX_STR): v is string => typeof v === 'string' && v.length <= max;
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(v);

export function isGesture(v: unknown): v is Gesture { return typeof v === 'string' && (GESTURE_NAMES as readonly string[]).includes(v); }

function parseRun(v: unknown): SyncRun | null {
  if (!isObj(v) || !isId(v.runId) || !isStr(v.testId, 120) || !isObj(v.params)) return null;
  if (v.view !== undefined && !isStr(v.view, 120)) return null;
  const run: SyncRun = { runId: v.runId, testId: v.testId, params: v.params };
  if (v.view !== undefined) run.view = v.view as string;
  const s = v.slate;
  if (s !== undefined) {
    if (!isObj(s) || typeof s.flash !== 'boolean' || typeof s.beep !== 'boolean' || !isNum(s.countdownSec) || !isStr(s.label)) return null;
    run.slate = { flash: s.flash, beep: s.beep, countdownSec: s.countdownSec, label: s.label as string };
  }
  const o = v.overlay;
  if (o !== undefined) {
    if (!isObj(o) || !isStr(o.text) || !['tl', 'tr', 'bl', 'br'].includes(o.corner as string) || typeof o.showClock !== 'boolean') return null;
    run.overlay = { text: o.text as string, corner: o.corner as 'tl', showClock: o.showClock };
  }
  return run;
}

export function parseRemoteState(v: unknown): RemoteState | null {
  if (!isObj(v) || !Array.isArray(v.tests) || v.tests.length > 500) return null;
  const tests: RemoteState['tests'] = [];
  for (const t of v.tests) {
    if (!isObj(t) || !isStr(t.id, 120) || !isStr(t.title) || !isStr(t.group)) return null;
    tests.push({ id: t.id as string, title: t.title as string, group: t.group as string });
  }
  const out: RemoteState = { tests };
  if (v.current !== undefined) {
    const c = v.current;
    if (!isObj(c) || !isStr(c.testId, 120) || !isStr(c.title)) return null;
    const cur: NonNullable<RemoteState['current']> = { testId: c.testId as string, title: c.title as string };
    if (c.view !== undefined) { if (!isStr(c.view, 120)) return null; cur.view = c.view; }
    if (c.views !== undefined) {
      if (!Array.isArray(c.views) || c.views.length > 50) return null;
      cur.views = [];
      for (const w of c.views) { if (!isObj(w) || !isStr(w.id, 120) || !isStr(w.title)) return null; cur.views.push({ id: w.id as string, title: w.title as string }); }
    }
    out.current = cur;
  }
  if (v.playlist !== undefined) {
    const p = v.playlist;
    if (!isObj(p) || !isStr(p.title) || !isNum(p.step) || !isNum(p.steps) || typeof p.running !== 'boolean') return null;
    out.playlist = { title: p.title as string, step: p.step, steps: p.steps, running: p.running, ...(isNum(p.remainingSec) ? { remainingSec: p.remainingSec } : {}) };
  }
  if (v.quick !== undefined) {
    const q = v.quick;
    if (!isObj(q) || !isStr(q.question, 400) || !Array.isArray(q.options) || q.options.length > 12) return null;
    const options: { key: string; label: string }[] = [];
    for (const o of q.options) { if (!isObj(o) || !isStr(o.key, 20) || !isStr(o.label, 80)) return null; options.push({ key: o.key as string, label: o.label as string }); }
    out.quick = { question: q.question as string, options };
  }
  if (v.swap !== undefined) {
    const s = v.swap;
    if (!isObj(s) || typeof s.ok !== 'boolean' || (s.reason !== undefined && !isStr(s.reason, 200))) return null;
    out.swap = { ok: s.ok, ...(s.reason !== undefined ? { reason: s.reason as string } : {}) };
  }
  return out;
}

function parseDisplay(v: unknown): PeerDisplay | null | undefined {
  if (v === undefined) return undefined;
  if (!isObj(v) || !isNum(v.w) || !isNum(v.h) || !isNum(v.hz) || !isNum(v.dpr)) return null;
  return { w: v.w, h: v.h, hz: v.hz, dpr: v.dpr };
}

/** The optional version fields; anything malformed is left out rather than dropping the frame. */
function parseAppInfo(j: Record<string, unknown>): AppInfo {
  const ids = Array.isArray(j.ids) && j.ids.length <= 500 && j.ids.every((i) => isStr(i, 120)) ? (j.ids as string[]) : undefined;
  return { ...(isStr(j.app, 40) ? { app: j.app } : {}), ...(ids ? { ids } : {}) };
}

/** Validate one JSON text frame. null = malformed / unknown type / wrong version (the caller drops or closes). */
export function parseMessage(raw: string): Msg | null {
  if (raw.length > 262_144) return null;
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return null; }
  if (!isObj(j) || typeof j.t !== 'string') return null;
  switch (j.t) {
    case 'hello': {
      if (j.v !== PROTOCOL_VERSION || !isStr(j.name, 80) || j.name.trim() === '') return null;
      if (!PEER_ROLES.includes(j.role as PeerRole)) return null;
      if (j.pin !== undefined && !(typeof j.pin === 'string' && /^\d{6}$/.test(j.pin))) return null;
      if (j.token !== undefined && !isStr(j.token, 200)) return null;
      if (!Array.isArray(j.caps) || j.caps.length > 30 || !j.caps.every((c) => isStr(c, 40))) return null;
      const display = parseDisplay(j.display);
      if (display === null) return null;
      return { t: 'hello', v: PROTOCOL_VERSION, ...(j.pin !== undefined ? { pin: j.pin } : {}), ...(j.token !== undefined ? { token: j.token as string } : {}), name: j.name, role: j.role as PeerRole, caps: j.caps as string[], ...(display ? { display } : {}), ...parseAppInfo(j) };
    }
    case 'ping': return isNum(j.t0) ? { t: 'ping', t0: j.t0 } : null;
    case 'pong': return isNum(j.t0) && isNum(j.t1) && isNum(j.t2) ? { t: 'pong', t0: j.t0, t1: j.t1, t2: j.t2 } : null;
    case 'clock': return isNum(j.offsetMs) && isNum(j.rttMs) && isNum(j.spreadMs) && isNum(j.samples)
      ? { t: 'clock', offsetMs: j.offsetMs, rttMs: j.rttMs, spreadMs: j.spreadMs, samples: j.samples } : null;
    case 'ready': return isId(j.runId) ? { t: 'ready', runId: j.runId } : null;
    case 'started': return isId(j.runId) && isNum(j.revealWallMs) && isNum(j.frameMs) ? { t: 'started', runId: j.runId, revealWallMs: j.revealWallMs, frameMs: j.frameMs } : null;
    case 'failed': return isId(j.runId) && isStr(j.error) ? { t: 'failed', runId: j.runId, error: j.error } : null;
    case 'remote': {
      if (!isStr(j.cmd, 40) || !(REMOTE_CMDS as readonly string[]).includes(j.cmd)) return null;
      if (j.args !== undefined && !isObj(j.args)) return null;
      return { t: 'remote', cmd: j.cmd, ...(j.args ? { args: j.args } : {}) };
    }
    case 'welcome':
      { const fl = normalizeFlavor(j.flavor); // an older host says 'private'
        return isId(j.peerId) && isStr(j.hostName, 80) && fl && isNum(j.v)
          ? { t: 'welcome', v: j.v, peerId: j.peerId, hostName: j.hostName, flavor: fl, ...parseAppInfo(j) } : null; }
    case 'prepare': {
      const run = parseRun(j.run);
      return run && isNum(j.provisionalHostWallMs) ? { t: 'prepare', run, provisionalHostWallMs: j.provisionalHostWallMs } : null;
    }
    case 'start': return isId(j.runId) && isNum(j.atHostWallMs) ? { t: 'start', runId: j.runId, atHostWallMs: j.atHostWallMs } : null;
    case 'stop': return j.runId === undefined ? { t: 'stop' } : isId(j.runId) ? { t: 'stop', runId: j.runId } : null;
    case 'state': {
      const state = parseRemoteState(j.state);
      return state ? { t: 'state', state } : null;
    }
    case 'error': return isStr(j.code, 40) && isStr(j.message) ? { t: 'error', code: j.code, message: j.message } : null;
    case 'view': return isStr(j.view, 120) ? { t: 'view', view: j.view } : null;
    case 'params': return isObj(j.params) ? { t: 'params', params: j.params } : null;
    case 'gesture': return isGesture(j.gesture) ? { t: 'gesture', gesture: j.gesture } : null;
    default: return null;
  }
}

export const encode = (m: Msg): string => JSON.stringify(m);

/** Messages a peer role may send once paired. */
export function allowedFromPeer(role: PeerRole, t: string): boolean {
  const common = ['ping', 'clock'];
  if (common.includes(t)) return true;
  if (role === 'remote') return ['remote', 'gesture', 'view', 'params'].includes(t);
  return ['ready', 'started', 'failed'].includes(t);
}
