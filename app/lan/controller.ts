// SPDX-License-Identifier: GPL-3.0-only
// LAN controller (P4): ties the server, the synced-start coordinator and the "join host" client to the app.
// Electron-free: main.ts supplies the window actions through `LanEnv`.
import QRCode from 'qrcode';
import type { Flavor, Gesture, MediaItem, SyncRun } from '../../core/types';
import { wallMs } from '../../core/runner/syncclock';
import type { LanHostOptions, LanJoinResult, LanPeerInfo, LanStatus } from '../shared';
import { Coordinator, type Participant, type PeerRunState, type SyncResult } from './coordinator';
import { LanClient, parseHostAddr } from './client';
import { LanServer, type Peer } from './server';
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
        this.coordinator.setParticipant({ id: peer.id, name: peer.name, role: peer.role, send: (m) => peer.send(m) });
      }
      this.schedulePush();
    });
    this.server.on('peer-leave', (peer: Peer) => { this.coordinator.removeParticipant(peer.id); this.schedulePush(); });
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
      joined: c && (c.addr || c.error) ? { connected: c.connected, addr: c.addr, hostName: c.hostName, clock: c.clock, error: c.error } : null,
      lastRun: this.lastRun,
      error: this.lastError,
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
    this.coordinator.stop(this.coordinator.syncedIds().filter((i) => i !== LOCAL_ID));
    await this.server.disable();
    this.url = null; this.urls = []; this.qrSvg = null; this.lastError = null;
    this.schedulePush();
    return this.status();
  }

  /** Synced start of the host's own window plus every app/browser client. Works with no peers (a local start). */
  async syncRun(run: SyncRun, opts: { displayId?: number } = {}): Promise<SyncResult> {
    this.syncDisplayId = typeof opts.displayId === 'number' ? opts.displayId : null;
    const r = await this.coordinator.run(run);
    this.lastRun = r;
    for (const p of r.peers) {
      const peer = this.server.peer(p.id);
      if (peer) { peer.lastErrorMs = p.errorMs ?? null; peer.state = p.state; }
    }
    this.schedulePush();
    return r;
  }

  newRunId(prefix = 'run'): string { return `${prefix}-${Date.now().toString(36)}-${++this.runSeq}`; }

  /** Stop the run on the peers (the host's own window is closed by the caller). */
  stopRun(): void { this.coordinator.stop(this.coordinator.syncedIds().filter((i) => i !== LOCAL_ID)); }

  publishState(state: RemoteState): void { this.server.publishState(state); }

  /** Panel actions that peers of the active run should follow. */
  relay(m: { t: 'view'; view: string } | { t: 'params'; params: Record<string, unknown> } | { t: 'gesture'; gesture: Gesture }): void {
    for (const id of this.coordinator.syncedIds()) {
      if (id === LOCAL_ID) continue;
      this.server.peer(id)?.send(m);
    }
  }

  /** The host's own test window closed: tell the peers of the last run. */
  localClosed(): void {
    if (this.server.enabled && this.coordinator.syncedIds().some((i) => i !== LOCAL_ID)) {
      const ids = this.coordinator.syncedIds().filter((i) => i !== LOCAL_ID);
      this.coordinator.stop(ids);
    }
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
      name: name.trim() || 'GGXR app', role: 'app-client', caps: ['canvas', 'video', 'audio', 'edid'],
      display: () => this.env.displayInfo(this.joinDisplayId),
    });
    this.client = client;
    client.on('status', () => this.schedulePush());
    client.on('prepare', (run: SyncRun, provisionalLocal: number) => {
      if (!this.env.local.prepare(run, provisionalLocal, this.joinDisplayId)) client.sendFailed(run.runId, 'could not open the test window');
    });
    client.on('start', (runId: string, atLocal: number) => this.env.local.start(runId, atLocal));
    client.on('stop', () => this.env.local.stop());
    client.on('view', (v: string) => this.env.local.view(v));
    client.on('params', (p: Record<string, unknown>) => this.env.local.params(p));
    client.on('gesture', (g: Gesture) => this.env.local.gesture(g));
    try {
      await client.connect(target.host, target.port, pin.trim());
      return { ok: true, status: this.status() };
    } catch (err) {
      return { ok: false, error: (err as Error).message, status: this.status() };
    } finally { this.schedulePush(); }
  }

  leave(): LanStatus {
    this.client?.disconnect();
    this.client = null;
    this.schedulePush();
    return this.status();
  }

  async shutdown(): Promise<void> {
    this.client?.disconnect();
    await this.server.disable();
  }
}
