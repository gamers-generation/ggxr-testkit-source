// SPDX-License-Identifier: GPL-3.0-only
// Synced start (P4): prepare -> wait for every ready (<= 5 s) -> start at a common host-wall time -> collect reveal times.
// The host's own test window is a participant like any peer (id 'host'). Transport-agnostic: participants have send().
import type { SyncRun } from '../../core/types';
import type { HostToPeer } from './protocol';

export const READY_TIMEOUT_MS = 5000;
/** Minimum time between "all ready" and the reveal (every window needs this to arm its frame loop). */
export const START_LEAD_MS = 1500;
/** The prepare message carries this provisional start, so tests that capture ctx.startAtMs at mount are already right. */
export const PROVISIONAL_MS = 2500;
const REVEAL_GRACE_MS = 3000;

/** The host test window's frame timeline: a recent rAF time (host wall ms) and the frame period. */
export interface FrameReport { rafWallMs: number; frameMs: number }

/**
 * Round `target` up onto the frame timeline (lastRaf + k*frameMs). The window reveals on the first frame with
 * t + frameMs/2 >= target, so a target sitting ON a frame time is half a frame from both rounding edges and tiny clock
 * differences cannot flip the chosen frame. No report, or frameMs unknown / absurd: unchanged.
 */
export function alignToFrames(target: number, f: FrameReport | undefined): number {
  if (!f || !Number.isFinite(f.rafWallMs) || !Number.isFinite(f.frameMs) || f.frameMs < 1 || f.frameMs > 500) return target;
  const k = Math.ceil((target - f.rafWallMs) / f.frameMs - 1e-9);
  return f.rafWallMs + k * f.frameMs;
}

export interface Participant {
  id: string;
  name: string;
  role: string;
  /** Deliver a host message to this participant. */
  send(m: HostToPeer): void;
}

export type PeerRunState = 'idle' | 'preparing' | 'ready' | 'revealed' | 'straggler' | 'failed';

export interface PeerRunResult {
  id: string; name: string; role: string;
  state: 'revealed' | 'straggler' | 'failed';
  /** Reveal time in host wall ms (as converted by the peer). */
  revealWallMs?: number;
  /** reveal - scheduled start, ms (positive = late). */
  errorMs?: number;
  frameMs?: number;
  error?: string;
}

export interface SyncResult {
  runId: string;
  testId: string;
  /** The scheduled start / reveal time, host wall ms. */
  startAtHostWallMs: number;
  peers: PeerRunResult[];
  /** Latest reveal minus earliest reveal across the participants that revealed (ms). */
  spreadMs: number;
  stragglers: string[];
}

export interface CoordinatorDeps {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  readyTimeoutMs?: number;
  startLeadMs?: number;
  provisionalMs?: number;
  onPeerState?(id: string, state: PeerRunState, errorMs?: number): void;
}

interface Active {
  run: SyncRun;
  ids: string[];
  phase: 'preparing' | 'armed' | 'done';
  startAt: number;
  ready: Set<string>;
  frames: Map<string, FrameReport>;
  failed: Map<string, string>;
  reveals: Map<string, { wall: number; frameMs: number }>;
  resolve(r: SyncResult): void;
  timers: unknown[];
  tryStart(): void;
  tryFinish(): void;
}

export class Coordinator {
  private readonly parts = new Map<string, Participant>();
  private active: Active | null = null;
  private lastIds: string[] = [];

  constructor(private readonly d: CoordinatorDeps) {}

  setParticipant(p: Participant): void { this.parts.set(p.id, p); }
  removeParticipant(id: string): void {
    this.parts.delete(id);
    const a = this.active;
    if (a && a.ids.includes(id)) {
      if (!a.reveals.has(id) && !a.failed.has(id)) a.failed.set(id, 'disconnected');
      a.tryStart();
      a.tryFinish();
    }
  }
  participantIds(): string[] { return [...this.parts.keys()]; }
  /** Participants of the current / last run (view, params and gesture are relayed to these). */
  syncedIds(): string[] { return this.active ? this.active.ids : this.lastIds.filter((i) => this.parts.has(i)); }
  get busy(): boolean { return this.active !== null; }

  /** Run one synced start. Resolves when every participant revealed, or ~3 s after the scheduled start. */
  run(run: SyncRun, only?: readonly string[]): Promise<SyncResult> {
    if (this.active) this.cancel('superseded');
    const ids = (only ?? [...this.parts.keys()]).filter((i) => this.parts.has(i));
    const d = this.d;
    const tReady = d.readyTimeoutMs ?? READY_TIMEOUT_MS;
    const lead = d.startLeadMs ?? START_LEAD_MS;
    const prov = d.provisionalMs ?? PROVISIONAL_MS;
    const t0 = d.now();
    const provisional = t0 + prov;
    return new Promise<SyncResult>((resolve) => {
      const a: Active = {
        run, ids, phase: 'preparing', startAt: provisional, ready: new Set(), frames: new Map(), failed: new Map(), reveals: new Map(),
        resolve, timers: [],
        tryStart: () => {
          if (a.phase !== 'preparing') return;
          const waiting = ids.filter((i) => !a.ready.has(i) && !a.failed.has(i));
          if (waiting.length > 0) return;
          go();
        },
        tryFinish: () => {
          if (a.phase !== 'armed') return;
          if (ids.every((i) => a.reveals.has(i) || a.failed.has(i))) finish();
        },
      };
      this.active = a;
      const go = () => {
        if (a.phase !== 'preparing') return;
        a.phase = 'armed';
        for (const t of a.timers) d.clearTimeout(t);
        a.timers = [];
        // Keep the provisional time when everyone is ready early enough; otherwise now + lead.
        a.startAt = Math.max(provisional, d.now() + lead);
        // Phase-align to the host window's own frame timeline (peers on other machines keep their own phase).
        for (const i of ids) if (this.parts.get(i)?.role === 'host') { a.startAt = alignToFrames(a.startAt, a.frames.get(i)); break; }
        for (const i of ids) {
          if (!a.ready.has(i)) { if (!a.failed.has(i)) a.failed.set(i, 'not ready in time'); d.onPeerState?.(i, 'straggler'); continue; }
          this.parts.get(i)?.send({ t: 'start', runId: run.runId, atHostWallMs: a.startAt });
        }
        a.timers.push(d.setTimeout(() => finish(), Math.max(0, a.startAt - d.now()) + REVEAL_GRACE_MS));
        a.tryFinish();
      };
      const finish = () => {
        if (a.phase === 'done') return;
        a.phase = 'done';
        for (const t of a.timers) d.clearTimeout(t);
        if (this.active === a) { this.active = null; this.lastIds = ids; }
        const peers: PeerRunResult[] = ids.map((i) => {
          const p = this.parts.get(i);
          const meta = { id: i, name: p?.name ?? i, role: p?.role ?? '' };
          const rv = a.reveals.get(i);
          if (rv) return { ...meta, state: 'revealed', revealWallMs: rv.wall, errorMs: rv.wall - a.startAt, frameMs: rv.frameMs };
          const err = a.failed.get(i);
          const notReady = !a.ready.has(i);
          const late = err === undefined || err === 'not ready in time' || err === 'disconnected';
          return { ...meta, state: late ? 'straggler' : 'failed', error: err ?? (notReady ? 'not ready in time' : 'no reveal report') };
        });
        const walls = peers.flatMap((p) => (p.revealWallMs !== undefined ? [p.revealWallMs] : []));
        const result: SyncResult = {
          runId: run.runId, testId: run.testId, startAtHostWallMs: a.startAt, peers,
          spreadMs: walls.length > 1 ? Math.max(...walls) - Math.min(...walls) : 0,
          stragglers: peers.filter((p) => p.state !== 'revealed').map((p) => p.id),
        };
        a.resolve(result);
      };
      if (ids.length === 0) { finish(); return; }
      a.timers.push(d.setTimeout(() => go(), tReady));
      for (const i of ids) {
        d.onPeerState?.(i, 'preparing');
        this.parts.get(i)?.send({ t: 'prepare', run, provisionalHostWallMs: provisional });
      }
    });
  }

  /** Incoming ready / started / failed from a participant. */
  onMessage(id: string, m: { t: string; runId?: string; revealWallMs?: number; frameMs?: number; rafWallMs?: number; error?: string }): void {
    const a = this.active;
    if (!a || !a.ids.includes(id) || m.runId !== a.run.runId) return;
    if (m.t === 'ready') {
      if (a.phase === 'preparing') {
        if (typeof m.rafWallMs === 'number' && typeof m.frameMs === 'number') a.frames.set(id, { rafWallMs: m.rafWallMs, frameMs: m.frameMs });
        a.ready.add(id); this.d.onPeerState?.(id, 'ready'); a.tryStart(); }
    } else if (m.t === 'started') {
      if (a.phase === 'armed' && typeof m.revealWallMs === 'number') {
        a.reveals.set(id, { wall: m.revealWallMs, frameMs: m.frameMs ?? 0 });
        this.d.onPeerState?.(id, 'revealed', m.revealWallMs - a.startAt);
        a.tryFinish();
      }
    } else if (m.t === 'failed') {
      a.failed.set(id, m.error ?? 'failed');
      this.d.onPeerState?.(id, 'failed');
      a.tryStart();
      a.tryFinish();
    }
  }

  /** Tell the participants to stop (and abort a pending run). */
  stop(only?: readonly string[]): void {
    const ids = only ?? this.syncedIds();
    if (this.active) this.cancel('stopped');
    for (const i of ids) this.parts.get(i)?.send({ t: 'stop' });
  }

  private cancel(reason: string): void {
    const a = this.active;
    if (!a) return;
    a.phase = 'done';
    for (const t of a.timers) this.d.clearTimeout(t);
    a.timers = [];
    this.active = null;
    this.lastIds = a.ids;
    a.resolve({
      runId: a.run.runId, testId: a.run.testId, startAtHostWallMs: a.startAt, spreadMs: 0, stragglers: a.ids,
      peers: a.ids.map((i) => ({ id: i, name: this.parts.get(i)?.name ?? i, role: this.parts.get(i)?.role ?? '', state: 'failed' as const, error: reason })),
    });
  }
}
