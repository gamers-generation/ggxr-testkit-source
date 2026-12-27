// SPDX-License-Identifier: GPL-3.0-only
// App-client ("Join host"): a WebSocket client in the main process. The user types IP:port and the PIN.
// It keeps the clock offset to the host, relays prepare/start/stop/view/params/gesture to the caller (main -> test
// window) and reports ready / started. No other outgoing connections exist in the app.
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import type { ClockEstimate, Gesture, SyncRun } from '../../core/types';
import { ClockSyncer, hostToLocal, localToHost, wallMs } from '../../core/runner/syncclock';
import { appInfo } from './compat';
import { encode, parseMessage, PROTOCOL_VERSION, WS_PATH, type HostToPeer, type PeerDisplay, type PeerRole } from './protocol';

/** The local start time is (re)computed this long before the start so the latest clock offset is used. */
export const START_REFRESH_MS = 400;

export interface LanClientOpts {
  name: string;
  role?: PeerRole;
  caps?: string[];
  display?: () => PeerDisplay | undefined;
  wall?: () => number;
  /** Test hook: extra one-way delay (ms) applied to every sent and received message (lan-sim). */
  latencyMs?: () => number;
  onLog?: (s: string) => void;
}

export interface LanClientStatus {
  connected: boolean;
  addr: string | null;
  hostName: string | null;
  flavor: 'local' | 'public' | null;
  clock: ClockEstimate | null;
  error: string | null;
}

/** Parse "ip", "ip:port" or "http://ip:port" typed by the user. Only IPv4 / hostnames, no paths. */
export function parseHostAddr(input: string, defaultPort: number): { host: string; port: number } | null {
  const t = input.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const m = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(t);
  if (!m) return null;
  const port = m[2] ? Number(m[2]) : defaultPort;
  if (port < 1 || port > 65535) return null;
  return { host: m[1], port };
}

/** Events: 'prepare'(run, provisionalLocalWallMs), 'start'(runId, atLocalWallMs), 'stop', 'view'(v), 'params'(p), 'gesture'(g), 'status'. */
export class LanClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private syncer: ClockSyncer | null = null;
  private st: LanClientStatus = { connected: false, addr: null, hostName: null, flavor: null, clock: null, error: null };
  private readonly wall: () => number;
  private manualClose = false;
  private startTimer: ReturnType<typeof setTimeout> | undefined;
  /** The host sent no version: it is 0.1.3 / 0.1.4. */
  oldHost = false;

  constructor(private readonly o: LanClientOpts) {
    super();
    this.wall = o.wall ?? wallMs;
  }

  status(): LanClientStatus { return { ...this.st }; }
  get offsetMs(): number { return this.st.clock?.offsetMs ?? 0; }
  get hasClock(): boolean { return this.st.clock !== null; }
  toLocal(hostMs: number): number { return hostToLocal(hostMs, this.offsetMs); }
  toHost(localMs: number): number { return localToHost(localMs, this.offsetMs); }

  private set(patch: Partial<LanClientStatus>): void { this.st = { ...this.st, ...patch }; this.emit('status', this.status()); }

  private sendRaw(m: Parameters<typeof encode>[0]): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const text = encode(m);
    const d = this.o.latencyMs?.() ?? 0;
    if (d > 0) setTimeout(() => { if (ws.readyState === WebSocket.OPEN) ws.send(text); }, d); else ws.send(text);
  }

  /** Resolves once the host accepted the hello (welcome received); rejects with a readable error. */
  connect(host: string, port: number, pin: string): Promise<void> {
    this.disconnect();
    this.manualClose = false;
    const addr = `${host}:${port}`;
    this.set({ connected: false, addr, hostName: null, flavor: null, clock: null, error: null });
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (msg: string) => { this.set({ connected: false, error: msg }); if (!settled) { settled = true; reject(new Error(msg)); } };
      const ws = new WebSocket(`ws://${host}:${port}${WS_PATH}`, { handshakeTimeout: 5000, maxPayload: 262_144, perMessageDeflate: false });
      this.ws = ws;
      ws.on('open', () => {
        const display = this.o.display?.();
        this.sendRaw({ t: 'hello', v: PROTOCOL_VERSION, pin, name: this.o.name, role: this.o.role ?? 'app-client', caps: this.o.caps ?? ['canvas', 'video', 'audio'], ...(display ? { display } : {}), ...appInfo() });
      });
      ws.on('message', (data) => {
        const text = data.toString('utf8');
        const d = this.o.latencyMs?.() ?? 0;
        if (d > 0) setTimeout(() => this.onText(text, () => { if (!settled) { settled = true; resolve(); } }), d);
        else this.onText(text, () => { if (!settled) { settled = true; resolve(); } });
      });
      ws.on('close', (code, reason) => {
        this.syncer?.stop();
        this.syncer = null;
        const why = code === 4401 ? 'wrong PIN or not authorised' : code === 4429 ? 'too many wrong PINs, wait a minute' : code === 4503 ? 'host is full' : reason.toString() || `closed (${code})`;
        if (this.ws === ws) this.ws = null;
        if (this.manualClose) this.set({ connected: false, hostName: null, clock: null, error: null });
        else fail(why);
      });
      ws.on('error', (err) => fail(err.message || 'connection failed'));
    });
  }

  disconnect(): void {
    this.manualClose = true;
    this.clearStart();
    this.syncer?.stop();
    this.syncer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) { try { ws.close(1000, 'bye'); } catch { /* already closed */ } }
    if (this.st.connected || this.st.addr) this.set({ connected: false, addr: null, hostName: null, clock: null, error: null });
  }

  private onText(text: string, onWelcome: () => void): void {
    const m = parseMessage(text) as HostToPeer | null;
    if (!m) return;
    switch (m.t) {
      case 'welcome':
        this.oldHost = !m.ids;
        this.set({ connected: true, hostName: m.hostName, flavor: m.flavor, error: null });
        this.syncer = new ClockSyncer({
          wall: this.wall,
          ping: (t0) => this.sendRaw({ t: 'ping', t0 }),
          onEstimate: (e, done) => {
            this.set({ clock: e });
            if (done) this.sendRaw({ t: 'clock', offsetMs: e.offsetMs, rttMs: e.rttMs, spreadMs: e.spreadMs, samples: e.samples });
          },
        });
        this.syncer.start();
        onWelcome();
        break;
      case 'pong': this.syncer?.onPong(m.t0, m.t1, m.t2); break;
      case 'prepare': if (this.st.error) this.set({ error: null }); this.emit('prepare', m.run as SyncRun, this.toLocal(m.provisionalHostWallMs)); break;
      case 'start': this.scheduleStart(m.runId, m.atHostWallMs); break;
      case 'stop': this.clearStart(); this.emit('stop', m.runId); break;
      case 'view': this.emit('view', m.view); break;
      case 'params': this.emit('params', m.params); break;
      case 'gesture': this.emit('gesture', m.gesture as Gesture); break;
      case 'error': this.set({ error: m.message }); break;
      default: break;
    }
  }

  /**
   * The start time arrives ~1.5 s ahead in host time. A clock burst can finish in between, so the conversion to local time
   * is done START_REFRESH_MS before the start (with the freshest offset) instead of at receipt. Starts already inside that
   * window are emitted at once.
   */
  private scheduleStart(runId: string, atHost: number): void {
    this.clearStart();
    const fire = () => { this.startTimer = undefined; this.emit('start', runId, this.toLocal(atHost)); };
    const wait = this.toLocal(atHost) - this.wall() - START_REFRESH_MS;
    if (wait > 0) this.startTimer = setTimeout(fire, wait); else fire();
  }
  private clearStart(): void { if (this.startTimer) { clearTimeout(this.startTimer); this.startTimer = undefined; } }

  sendReady(runId: string): void { this.sendRaw({ t: 'ready', runId }); }
  sendFailed(runId: string, error: string): void { this.sendRaw({ t: 'failed', runId, error }); }
  /** `revealLocalWallMs` is in this machine's wall clock; it is converted to the host's. */
  sendStarted(runId: string, revealLocalWallMs: number, frameMs: number): void {
    this.sendRaw({ t: 'started', runId, revealWallMs: this.toHost(revealLocalWallMs), frameMs });
  }
}
