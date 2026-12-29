// SPDX-License-Identifier: GPL-3.0-only
// LAN controller (P4): ties the server, the synced-start coordinator and the "join host" client to the app.
// Electron-free: main.ts supplies the window actions through `LanEnv`.
import { ENTRY_VIEWS, resolveRef, type OldRef, type Params } from '../../core/tests/aliases';
import QRCode from 'qrcode';
import type { Flavor, Gesture, MediaItem, SyncRun } from '../../core/types';
import { wallMs } from '../../core/runner/syncclock';
import { withSyncList } from '../../core/media/sync-list';
import type { LanHostOptions, LanJoinResult, LanPeerInfo, LanStatus } from '../shared';
import { Coordinator, START_LEAD_MS, type Participant, type PeerRunState, type SyncResult } from './coordinator';
import { LanClient, parseHostAddr } from './client';
import { LanServer, type Peer } from './server';
import { canOpen, concreteRef, knownViewId, planFor, SHARED_VIEW_IDS, UPDATE_MESSAGE, type ConcreteRef, type PeerPlan } from './compat';
import { DEFAULT_PORT, type HostToPeer, type PeerDisplay, type RemoteState } from './protocol';
import type { MediaRoots } from '../media-protocol';

/** What the controller needs from the test window side (main.ts implements it). */
export interface LocalTest {
  /** Open the test window (on `displayId` or the default display) and mount the run behind the cover. false = could not. */
  prepare(run: SyncRun, provisionalWallMs: number, displayId: number | null): boolean;
  /** The final start time (this machine's wall clock). */
  start(runId: string, atWallMs: number): void;
  stop(): void;
  view(view: string): void;
  params(params: Record<string, unknown>): void;
  gesture(g: Gesture): void;
}

export interface LanEnv {
  flavor: Flavor;
  hostName: string;
  webDir: string;
  roots(): MediaRoots;
  mediaItems(): MediaItem[];
  local: LocalTest;
  /** Display size/rate of the test window, sent in hello. */
  displayInfo(displayId: number | null): PeerDisplay | undefined;
  /** Remote commands the main process does not handle (forwarded to the panel). */
  forwardRemote(cmd: string, args: Record<string, unknown>, from: string): void;
  /** Remote commands main handles itself (gesture, closeTest, setView, padNav). Return true if handled. */
  handleRemote(cmd: string, args: Record<string, unknown>): boolean;
  pushStatus(s: LanStatus): void;
  log?(s: string): void;
}

const LOCAL_ID = 'host';

/** Host side: the last synced run as it is now (view switches and settings applied), and how each peer gets it. */
interface HostRun {
  run: SyncRun;
  ref: ConcreteRef;
  /** Settings per view, kept across switches like the test window does. */
  views: Map<string, Params>;
  plans: Map<string, PeerPlan>;
  stopped: boolean;
}

/** Peer side: what an older host runs, by its own ids. */
interface OldHostRun { run: SyncRun; current: string; params: Map<string, Params> }

/** The run message for a peer that needs an old test id. */
const asOld = (run: SyncRun, old: OldRef): SyncRun => ({
  runId: run.runId, testId: old.testId, params: old.params,
  ...(run.slate ? { slate: run.slate } : {}), ...(run.overlay ? { overlay: run.overlay } : {}),
});

export class LanController {
  readonly server: LanServer;
  readonly coordinator: Coordinator;
  private client: LanClient | null = null;
  private joinDisplayId: number | null = null;
  private syncDisplayId: number | null = null;
  private qrSvg: string | null = null;
  private url: string | null = null;
  private urls: string[] = [];
  private lastRun: SyncResult | null = null;
  private lastError: string | null = null;
  private pushTimer: NodeJS.Timeout | undefined;
  private runSeq = 0;
  private runTestId = '';
  private hostRun: HostRun | null = null;
  private oldHostRun: OldHostRun | null = null;
  /** Peer side: the host sent something this version cannot open. */
  private needsUpdate = false;

  constructor(private readonly env: LanEnv) {
    this.server = new LanServer({ flavor: env.flavor, webDir: env.webDir, hostName: env.hostName, roots: env.roots, mediaItems: env.mediaItems });
    this.coordinator = new Coordinator({
      now: wallMs,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
      onPeerState: (id, state, errorMs) => this.onPeerState(id, state, errorMs),
    });
    // The host's own test window takes part in every synced run, like a peer.
    this.coordinator.setParticipant({
      id: LOCAL_ID, name: 'This PC', role: 'host',
      send: (m: HostToPeer) => {
        if (m.t === 'prepare') {
          if (!env.local.prepare(m.run, m.provisionalHostWallMs, this.syncDisplayId)) this.coordinator.onMessage(LOCAL_ID, { t: 'failed', runId: m.run.runId, error: 'could not open the test window' });
        } else if (m.t === 'start') env.local.start(m.runId, m.atHostWallMs);
        else if (m.t === 'stop') env.local.stop();
      },
    });

    this.server.on('peer-join', (peer: Peer) => {
      if (peer.role !== 'remote') {
        this.coordinator.setParticipant({ id: peer.id, name: peer.name, role: peer.role, send: (m) => peer.send(this.forPeer(peer.id, m)) });
      }
      this.schedulePush();
    });
    this.server.on('peer-leave', (peer: Peer) => { this.hostRun?.plans.delete(peer.id); this.coordinator.removeParticipant(peer.id); this.schedulePush(); });
    this.server.on('peer-update', () => this.schedulePush());
    this.server.on('message', (peer: Peer, m: { t: string; runId?: string; revealWallMs?: number; frameMs?: number; error?: string; gesture?: string; view?: string; params?: Record<string, unknown> }) => {
      if (m.t === 'ready' || m.t === 'started' || m.t === 'failed') this.coordinator.onMessage(peer.id, m);
      else if (peer.role === 'remote') {
        if (m.t === 'gesture' && m.gesture) this.remote(peer, 'gesture', { gesture: m.gesture });
        else if (m.t === 'view' && m.view) this.remote(peer, 'setView', { view: m.view });
      }
    });
    this.server.on('remote', (peer: Peer, cmd: string, args: Record<string, unknown>) => this.remote(peer, cmd, args));
  }

  private remote(peer: Peer, cmd: string, args: Record<string, unknown>): void {
    if (!this.env.handleRemote(cmd, args)) this.env.forwardRemote(cmd, args, peer.name);
  }

  /** A peer on an older version gets the run under the old test id. */
  private forPeer(peerId: string, m: HostToPeer): HostToPeer {
    const plan = this.hostRun?.plans.get(peerId);
    return m.t === 'prepare' && plan?.ok && plan.old ? { ...m, run: asOld(m.run, plan.old) } : m;
  }

  /** This peer cannot show what the host shows: close its test (no stale pattern) and say so on both sides. */
  private refuse(peer: Peer): void {
    peer.send({ t: 'stop' });
    peer.send({ t: 'error', code: 'update', message: UPDATE_MESSAGE });
    peer.state = 'failed';
    this.env.log?.(`[lan] ${peer.name} (${peer.app ?? '0.1.x'}) cannot show this: ${UPDATE_MESSAGE}`);
    this.schedulePush();
  }

  private updateNotice(): string | null {
    const names = [...(this.hostRun?.plans ?? [])].flatMap(([id, plan]) => {
      const peer = plan.ok ? undefined : this.server.peer(id);
      return peer ? [peer.name] : [];
    });
    return names.length ? `${UPDATE_MESSAGE}: ${names.join(', ')}` : null;
  }

  private onPeerState(id: string, state: PeerRunState, errorMs?: number): void {
    const p = this.server.peer(id);
    if (p) { p.state = state; if (errorMs !== undefined) p.lastErrorMs = errorMs; }
    this.schedulePush();
  }

  // ---- status ------------------------------------------------------------------------------------------------------

  status(): LanStatus {
    const cur = this.server.current;
    const peers: LanPeerInfo[] = this.server.peerList().map((p) => ({
      id: p.id, name: p.name, role: p.role, addr: p.addr,
      offsetMs: p.clock?.offsetMs ?? null, rttMs: p.clock?.rttMs ?? null, spreadMs: p.clock?.spreadMs ?? null,
      lastErrorMs: p.lastErrorMs, state: p.state, ...(p.display ? { display: p.display } : {}),
    }));
    const c = this.client?.status();
    return {
      enabled: this.server.enabled,
      port: cur?.port ?? null,
      ips: cur?.ips ?? [],
      pin: cur?.pin ?? null,
      url: this.url,
      urls: this.urls,
      qrSvg: this.qrSvg,
      peers,
      joined: c && (c.addr || c.error) ? { connected: c.connected, addr: c.addr, hostName: c.hostName, clock: c.clock, error: this.needsUpdate ? UPDATE_MESSAGE : c.error } : null,
      lastRun: this.lastRun,
      error: this.lastError ?? this.updateNotice(),
    };
  }

  schedulePush(): void {
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => { this.pushTimer = undefined; this.env.pushStatus(this.status()); }, 150);
  }

  // ---- host --------------------------------------------------------------------------------------------------------

  async hostStart(opts: LanHostOptions & { pin?: string } = {}): Promise<LanStatus> {
    if (this.client?.status().addr) { this.lastError = 'Leave the joined host first.'; return this.status(); }
    this.lastError = null;
    try {
      const info = await this.server.enable({ ...(opts.port ? { port: opts.port } : {}), ...(opts.pin ? { pin: opts.pin } : {}) });
      const ips = info.ips.length > 0 ? info.ips : ['127.0.0.1'];
      this.urls = ips.map((ip) => `http://${ip}:${info.port}/?pin=${info.pin}`);
      this.url = this.urls[0];
      this.qrSvg = await QRCode.toString(this.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    } catch (err) {
      this.lastError = `LAN sync could not start: ${(err as Error).message}`;
    }
    this.schedulePush();
    return this.status();
  }

  async hostStop(): Promise<LanStatus> {
    this.stopRun();
    this.hostRun = null;
    await this.server.disable();
    this.url = null; this.urls = []; this.qrSvg = null; this.lastError = null;
    this.schedulePush();
    return this.status();
  }

  /** Synced start of the host's own window plus every app/browser client. Works with no peers (a local start). */
  async syncRun(run: SyncRun, opts: { displayId?: number } = {}): Promise<SyncResult> {
    this.syncDisplayId = typeof opts.displayId === 'number' ? opts.displayId : null;
    // "My media" files are never sent: the run carries the playlist (own files by title) so peers can match their copies.
    const ref = resolveRef(run);
    this.runTestId = ref.view ?? ref.testId;
    const sent: SyncRun = { ...run, params: withSyncList(this.runTestId, run.params, this.env.mediaItems()) };
    const now = concreteRef(sent);
    const plans = new Map<string, PeerPlan>();
    const only = [LOCAL_ID];
    const refused: Peer[] = [];
    for (const peer of this.server.peerList()) {
      if (peer.role === 'remote') continue;
      const plan = planFor(peer.ids, now);
      plans.set(peer.id, plan);
      if (plan.ok) only.push(peer.id); else refused.push(peer);
    }
    this.hostRun = { run: sent, ref: now, views: new Map(now.view ? [[now.view, now.params]] : []), plans, stopped: false };
    for (const peer of refused) this.refuse(peer);
    const done = await this.coordinator.run(sent, only);
    const r: SyncResult = { ...done, peers: [...done.peers, ...refused.map((p) => ({ id: p.id, name: p.name, role: p.role, state: 'failed' as const, error: UPDATE_MESSAGE }))] };
    this.lastRun = r;
    for (const p of r.peers) {
      const peer = this.server.peer(p.id);
      if (peer) { peer.lastErrorMs = p.errorMs ?? null; peer.state = p.state; }
    }
    this.schedulePush();
    return r;
  }

  /** The target display was swapped: later synced runs open there. */
  setDisplay(displayId: number): void {
    if (this.client) this.joinDisplayId = displayId;
    if (this.syncDisplayId !== null) this.syncDisplayId = displayId;
  }

  newRunId(prefix = 'run'): string { return `${prefix}-${Date.now().toString(36)}-${++this.runSeq}`; }

  /** Stop the run on the peers (the host's own window is closed by the caller). */
  stopRun(): void {
    const ids = this.runPeerIds();
    if (this.hostRun) this.hostRun.stopped = true;
    this.coordinator.stop(ids);
  }

  /** Peers of the last run, including those that were left out of the synced start. */
  private runPeerIds(): string[] {
    return [...new Set([...this.coordinator.syncedIds(), ...(this.hostRun?.plans.keys() ?? [])])].filter((i) => i !== LOCAL_ID);
  }

  publishState(state: RemoteState): void { this.server.publishState(state); }

  /** Panel actions that peers of the active run should follow. */
  relay(m: { t: 'view'; view: string } | { t: 'params'; params: Record<string, unknown> } | { t: 'gesture'; gesture: Gesture }): void {
    if (m.t === 'params') m = { t: 'params', params: withSyncList(this.runTestId, m.params, this.env.mediaItems()) };
    const h = this.hostRun;
    const before = h?.ref;
    if (h) this.follow(h, m);
    for (const id of this.runPeerIds()) {
      const peer = this.server.peer(id);
      if (!peer) continue;
      if (h && before) this.relayTo(peer, h, before, m); else peer.send(m);
    }
  }

  /** Keep the host's run current: the view and settings the host's window shows after this message. */
  private follow(h: HostRun, m: { t: 'view'; view: string } | { t: 'params'; params: Params } | { t: 'gesture' }): void {
    if (m.t === 'view') {
      const r = resolveRef({ testId: h.ref.testId, view: m.view });
      // An id that is no view of anything here: the test window ignores it, so does this.
      if (!r.view || !ENTRY_VIEWS[r.testId]?.includes(r.view)) return;
      h.ref = { testId: r.testId, view: r.view, params: h.views.get(r.view) ?? r.params ?? {} };
    } else if (m.t === 'params') {
      const params = { ...h.ref.params, ...m.params };
      if (m.params.filter !== undefined && m.params.syncList === undefined) delete params.syncList;
      h.ref = { ...h.ref, params };
    } else return;
    if (h.ref.view) h.views.set(h.ref.view, h.ref.params);
  }

  private relayTo(peer: Peer, h: HostRun, before: ConcreteRef, m: { t: 'view'; view: string } | { t: 'params'; params: Params } | { t: 'gesture'; gesture: Gesture }): void {
    const was = h.plans.get(peer.id);
    if (!was) return;
    if (m.t === 'gesture') {
      if (!was.ok) return;
      if (was.old?.stopGestures?.includes(m.gesture)) { h.plans.set(peer.id, { ok: false }); this.refuse(peer); }
      else if (!was.old?.skipGestures?.includes(m.gesture)) peer.send(m);
      return;
    }
    const plan = planFor(peer.ids, h.ref);
    // A current peer that had the view takes the message itself.
    if (peer.ids && was.ok && plan.ok) { peer.send(m); return; }
    h.plans.set(peer.id, plan);
    if (!plan.ok) { if (was.ok) this.refuse(peer); return; }
    this.schedulePush();
    if (h.stopped) return;
    if (was.ok && was.old && plan.old && was.old.testId === plan.old.testId && before.view === h.ref.view) {
      const prev = was.old.params;
      const changed = Object.fromEntries(Object.entries(plan.old.params).filter(([k, v]) => JSON.stringify(prev[k]) !== JSON.stringify(v)));
      if (Object.keys(changed).length) peer.send({ t: 'params', params: changed });
      return;
    }
    // An old test cannot turn into another one by message: open it again, under the same run id.
    const at = wallMs() + START_LEAD_MS;
    const run: SyncRun = { runId: h.run.runId, testId: h.ref.testId, params: h.ref.params, ...(h.ref.view ? { view: h.ref.view } : {}), ...(h.run.overlay ? { overlay: h.run.overlay } : {}) };
    peer.send({ t: 'prepare', run: plan.old ? asOld(run, plan.old) : run, provisionalHostWallMs: at });
    peer.send({ t: 'start', runId: h.run.runId, atHostWallMs: at });
  }

  /** The host's own test window closed: tell the peers of the last run. */
  localClosed(): void {
    if (this.server.enabled && this.runPeerIds().length > 0) this.stopRun();
    if (this.client?.status().connected) { /* the host decides; nothing to do */ }
  }

  // ---- test window reports (from main's IPC) -----------------------------------------------------------------------

  localReady(runId: string, frame?: { rafWallMs: number; frameMs: number }): void {
    if (this.client?.status().connected) this.client.sendReady(runId);
    else this.coordinator.onMessage(LOCAL_ID, { t: 'ready', runId, ...(frame ?? {}) });
  }
  localRevealed(runId: string, wallMsLocal: number, frameMs: number): void {
    if (this.client?.status().connected) this.client.sendStarted(runId, wallMsLocal, frameMs);
    else this.coordinator.onMessage(LOCAL_ID, { t: 'started', runId, revealWallMs: wallMsLocal, frameMs });
  }
  localFailed(runId: string, error: string): void {
    if (this.client?.status().connected) this.client.sendFailed(runId, error);
    else this.coordinator.onMessage(LOCAL_ID, { t: 'failed', runId, error });
  }

  // ---- join (app-client) -------------------------------------------------------------------------------------------

  async join(addr: string, pin: string, name: string, opts: { displayId?: number } = {}): Promise<LanJoinResult> {
    if (this.server.enabled) return { ok: false, error: 'Turn LAN sync off before joining another host.', status: this.status() };
    const target = parseHostAddr(addr, DEFAULT_PORT);
    if (!target) return { ok: false, error: 'Address looks wrong. Use IP or IP:port, e.g. 192.168.1.20:47820.', status: this.status() };
    if (!/^\d{6}$/.test(pin.trim())) return { ok: false, error: 'The PIN is 6 digits.', status: this.status() };
    this.client?.disconnect();
    this.joinDisplayId = typeof opts.displayId === 'number' ? opts.displayId : null;
    const client = new LanClient({
      name: name.trim() || 'HPDL app', role: 'app-client', caps: ['canvas', 'video', 'audio', 'edid'],
      display: () => this.env.displayInfo(this.joinDisplayId),
    });
    this.client = client;
    client.on('status', () => this.schedulePush());
    this.needsUpdate = false;
    this.oldHostRun = null;
    client.on('prepare', (run: SyncRun, provisionalLocal: number) => {
      if (!canOpen(run)) { this.cannotOpen(); client.sendFailed(run.runId, UPDATE_MESSAGE); return; }
      this.needsUpdate = false;
      const raw = run.view ?? run.testId;
      this.oldHostRun = client.oldHost ? { run, current: raw, params: new Map([[raw, run.params]]) } : null;
      if (!this.env.local.prepare(run, provisionalLocal, this.joinDisplayId)) client.sendFailed(run.runId, 'could not open the test window');
    });
    client.on('start', (runId: string, atLocal: number) => this.env.local.start(runId, atLocal));
    client.on('stop', () => this.env.local.stop());
    client.on('view', (v: string) => this.peerView(v));
    client.on('params', (p: Record<string, unknown>) => {
      const o = this.oldHostRun;
      if (o) o.params.set(o.current, { ...o.params.get(o.current), ...p });
      this.env.local.params(p);
    });
    client.on('gesture', (g: Gesture) => this.env.local.gesture(g));
    try {
      await client.connect(target.host, target.port, pin.trim());
      return { ok: true, status: this.status() };
    } catch (err) {
      return { ok: false, error: (err as Error).message, status: this.status() };
    } finally { this.schedulePush(); }
  }

  private cannotOpen(): void {
    this.needsUpdate = true;
    this.oldHostRun = null;
    this.env.local.stop();
    this.schedulePush();
  }

  private peerView(view: string): void {
    if (!knownViewId(view)) { this.cannotOpen(); return; }
    const o = this.oldHostRun;
    if (!o || view === o.current) { this.env.local.view(view); return; }
    const reopen = SHARED_VIEW_IDS.has(view) || SHARED_VIEW_IDS.has(o.current);
    o.current = view;
    if (!reopen) { this.env.local.view(view); return; }
    const run: SyncRun = { runId: o.run.runId, testId: view, params: o.params.get(view) ?? {}, ...(o.run.overlay ? { overlay: o.run.overlay } : {}) };
    const now = wallMs();
    if (this.env.local.prepare(run, now, this.joinDisplayId)) this.env.local.start(run.runId, now);
  }

  leave(): LanStatus {
    this.client?.disconnect();
    this.client = null;
    this.needsUpdate = false;
    this.oldHostRun = null;
    this.schedulePush();
    return this.status();
  }

  async shutdown(): Promise<void> {
    this.client?.disconnect();
    await this.server.disable();
  }
}
