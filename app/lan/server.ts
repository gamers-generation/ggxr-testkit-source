// SPDX-License-Identifier: GPL-3.0-only
// LAN host server (P4): HTTP + WebSocket in the main process, off until enable().
// Serves ONLY the built web client / remote pages and media files of the loaded packs, to paired peers. Node + ws only;
// no electron import so it is unit-testable and lan-sim can run it.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { Duplex } from 'node:stream';
import { Readable } from 'node:stream';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import type { Flavor, MediaItem } from '../../core/types';
import { wallMs } from '../../core/runner/syncclock';
import { contentTypeFor, handleMediaRequest, MEDIA_SCHEME, type MediaRoots } from '../media-protocol';
import { Pairing, TOKEN_TTL_MS } from './auth';
import { appInfo } from './compat';
import { lanIps } from './ips';
import {
  allowedFromPeer, DEFAULT_PORT, encode, parseMessage, PROTOCOL_VERSION, WS_PATH,
  type HelloMsg, type HostToPeer, type PeerDisplay, type PeerRole, type RemoteState, type PeerToHost,
} from './protocol';
import type { PeerRunState } from './coordinator';

export const COOKIE = 'ggxr_lan';
const HELLO_TIMEOUT_MS = 5000;
const MAX_PEERS = 16;
const MAX_UNAUTH_PER_IP = 6;
const PORT_TRIES = 30;

export interface LanServerDeps {
  flavor: Flavor;
  /** Folder with the built web client (client.html, remote.html, assets/). */
  webDir: string;
  hostName: string;
  roots(): MediaRoots;
  /** Items with ggxr-media:// URLs (MediaState.rendererItems). */
  mediaItems(): MediaItem[];
  pairing?: Pairing;
  wall?: () => number;
  /** Override for tests: addresses to report. */
  ips?: () => string[];
}

export interface PeerClock { offsetMs: number; rttMs: number; spreadMs: number; samples: number }

export interface Peer {
  id: string;
  name: string;
  role: PeerRole;
  addr: string;
  caps: string[];
  display?: PeerDisplay;
  /** From hello; both absent on 0.1.3 / 0.1.4. */
  app?: string;
  ids?: string[];
  clock: PeerClock | null;
  lastErrorMs: number | null;
  state: PeerRunState;
  connectedAt: number;
  send(m: HostToPeer): void;
  close(): void;
}

export interface LanServerInfo { port: number; ips: string[]; pin: string }

interface Conn { ws: WebSocket; ip: string; cookieToken: string | null; peer: Peer | null; timer: NodeJS.Timeout }

/** Events: 'peer-join'(peer), 'peer-leave'(peer), 'peer-update'(peer), 'message'(peer, msg), 'remote'(peer, cmd, args). */
export class LanServer extends EventEmitter {
  readonly pairing: Pairing;
  private http: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private conns = new Set<Conn>();
  private peers = new Map<string, Peer>();
  private seq = 0;
  private info: LanServerInfo | null = null;
  private lastState: RemoteState | null = null;
  private readonly wall: () => number;

  constructor(private readonly d: LanServerDeps) {
    super();
    this.pairing = d.pairing ?? new Pairing();
    this.wall = d.wall ?? wallMs;
  }

  get enabled(): boolean { return this.http !== null; }
  get current(): LanServerInfo | null { return this.info; }
  peerList(): Peer[] { return [...this.peers.values()]; }
  peer(id: string): Peer | undefined { return this.peers.get(id); }

  /** Start listening on all IPv4 interfaces. Tries `port`, then the next ports when busy. Regenerates the PIN. */
  async enable(opts: { port?: number; pin?: string } = {}): Promise<LanServerInfo> {
    if (this.http) return this.info!;
    const pin = this.pairing.regenerate(opts.pin);
    const base = opts.port ?? DEFAULT_PORT;
    const server = http.createServer((req, res) => { void this.onRequest(req, res); });
    server.on('upgrade', (req, socket, head) => this.onUpgrade(req, socket, head));
    server.keepAliveTimeout = 5000;
    let port = -1;
    for (let i = 0; i < PORT_TRIES && port < 0; i++) {
      const tryPort = base === 0 ? 0 : base + i;
      port = await new Promise<number>((resolve, reject) => {
        const onErr = (err: NodeJS.ErrnoException) => { server.off('listening', onOk); if (err.code === 'EADDRINUSE' || err.code === 'EACCES') resolve(-1); else reject(err); };
        const onOk = () => { server.off('error', onErr); resolve((server.address() as { port: number }).port); };
        server.once('error', onErr);
        server.once('listening', onOk);
        server.listen(tryPort, '0.0.0.0');
      });
    }
    if (port < 0) throw new Error(`no free port from ${base} to ${base + PORT_TRIES - 1}`);
    this.http = server;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 262_144, perMessageDeflate: false });
    this.info = { port, ips: (this.d.ips ?? lanIps)(), pin };
    return this.info;
  }

  /** Close the listener and every socket. */
  async disable(): Promise<void> {
    const server = this.http;
    if (!server) return;
    this.http = null;
    this.info = null;
    this.lastState = null;
    for (const c of [...this.conns]) { clearTimeout(c.timer); c.ws.terminate(); }
    this.conns.clear();
    const gone = [...this.peers.values()];
    this.peers.clear();
    for (const p of gone) this.emit('peer-leave', p);
    this.wss?.close();
    this.wss = null;
    this.pairing.regenerate();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  broadcast(m: HostToPeer, filter?: (p: Peer) => boolean): void {
    for (const p of this.peers.values()) if (!filter || filter(p)) p.send(m);
  }

  /** Remember the phone remote's state and push it to every remote. */
  publishState(state: RemoteState): void {
    this.lastState = state;
    this.broadcast({ t: 'state', state }, (p) => p.role === 'remote');
  }

  touch(peer: Peer): void { this.emit('peer-update', peer); }

  // ---- HTTP ----------------------------------------------------------------------------------------------------

  private cspFor(req: http.IncomingMessage): string {
    const host = String(req.headers.host ?? '').replace(/[^\w.:\-\[\]]/g, '');
    return `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'self' ws://${host} blob: data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
  }

  private cookieToken(req: http.IncomingMessage): string | null {
    const c = req.headers.cookie;
    if (c) for (const part of c.split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
    }
    const a = req.headers.authorization;
    if (typeof a === 'string' && a.startsWith('Bearer ')) return a.slice(7).trim();
    return null;
  }

  private ipOf(req: { socket: { remoteAddress?: string } }): string {
    return (req.socket.remoteAddress ?? '?').replace(/^::ffff:/, '');
  }

  private setCookie(token: string): string {
    return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(TOKEN_TTL_MS / 1000)}`;
  }

  private send(res: http.ServerResponse, status: number, body: string | Buffer, headers: Record<string, string | string[]> = {}): void {
    res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...headers });
    res.end(body);
  }

  private page(res: http.ServerResponse, req: http.IncomingMessage, status: number, title: string, bodyHtml: string, headers: Record<string, string | string[]> = {}): void {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{margin:0;padding:24px;background:#101216;color:#e6e9ef;font:18px/1.5 system-ui,sans-serif}h1{font-size:22px}a.b,button{display:block;width:100%;box-sizing:border-box;margin:12px 0;padding:18px;border:0;border-radius:12px;background:#2d6cdf;color:#fff;font:600 20px system-ui;text-align:center;text-decoration:none}input{width:100%;box-sizing:border-box;padding:14px;font:28px ui-monospace,monospace;letter-spacing:6px;border-radius:10px;border:1px solid #444;background:#1a1d23;color:#fff}.m{color:#9aa4b2;font-size:15px}</style></head><body>${bodyHtml}</body></html>`;
    this.send(res, status, html, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': this.cspFor(req).replace("script-src 'self'", "script-src 'none'"), ...headers });
  }

  private denied(res: http.ServerResponse, req: http.IncomingMessage, locked = 0): void {
    if (locked > 0) {
      this.page(res, req, 429, 'Locked', `<h1>Too many wrong PINs</h1><p class="m">Try again in ${locked} s.</p>`, { 'Retry-After': String(locked) });
      return;
    }
    this.page(res, req, 401, 'GGXR LAN sync', `<h1>GGXR Test Kit: enter the PIN</h1><form method="post" action="/pair"><input name="pin" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off" autofocus><button type="submit">Connect</button></form><p class="m">The 6-digit PIN is shown in the GGXR control panel (LAN sync).</p>`);
  }

  private async readBody(req: http.IncomingMessage, max = 2048): Promise<string | null> {
    return new Promise((resolve) => {
      let n = 0; const parts: Buffer[] = [];
      req.on('data', (b: Buffer) => { n += b.length; if (n > max) { resolve(null); req.destroy(); } else parts.push(b); });
      req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
      req.on('error', () => resolve(null));
    });
  }

  private authed(req: http.IncomingMessage): boolean {
    return this.pairing.checkToken(this.cookieToken(req));
  }

  private async onRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      if (!this.http) { res.destroy(); return; }
      const ip = this.ipOf(req);
      const url = new URL(req.url ?? '/', 'http://x');
      const raw = (req.url ?? '/').split('?')[0];
      const pathname = url.pathname;
      const method = req.method ?? 'GET';

      if (pathname === '/pair' && method === 'POST') {
        const body = await this.readBody(req);
        let pin: unknown;
        const form = String(req.headers['content-type'] ?? '').includes('application/x-www-form-urlencoded');
        if (body !== null) {
          try { pin = form ? new URLSearchParams(body).get('pin') : (JSON.parse(body) as { pin?: unknown }).pin; } catch { pin = undefined; }
        }
        const r = this.pairing.pair(ip, pin);
        if (!r.ok) {
          if (r.reason === 'locked') { this.denied(res, req, r.retryAfterSec); return; }
          this.denied(res, req);
          return;
        }
        if (form) { this.send(res, 303, '', { Location: '/', 'Set-Cookie': this.setCookie(r.token) }); return; }
        this.send(res, 200, JSON.stringify({ token: r.token }), { 'Content-Type': 'application/json', 'Set-Cookie': this.setCookie(r.token) });
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') { this.send(res, 405, 'method not allowed', { Allow: 'GET, HEAD, POST' }); return; }

      // /?pin=NNNNNN pairs and redirects (the PIN does not stay in the address bar).
      const pinParam = url.searchParams.get('pin');
      if (pathname === '/' && pinParam !== null) {
        const r = this.pairing.pair(ip, pinParam);
        if (!r.ok) { this.denied(res, req, r.reason === 'locked' ? r.retryAfterSec : 0); return; }
        const to = url.searchParams.get('to');
        this.send(res, 302, '', { Location: to === 'remote' ? '/remote' : to === 'client' ? '/client' : '/', 'Set-Cookie': this.setCookie(r.token) });
        return;
      }

      const locked = this.pairing.lockedFor(ip);
      if (!this.authed(req)) { this.denied(res, req, locked); return; }

      if (pathname === '/') {
        this.page(res, req, 200, 'GGXR Test Kit', `<h1>GGXR Test Kit: ${escapeHtml(this.d.hostName)}</h1><a class="b" href="/client">Browser client (run tests on this device)</a><a class="b" href="/remote">Phone remote</a><p class="m">Connected. This page only exists while LAN sync is on.</p>`);
        return;
      }
      if (pathname === '/client' || pathname === '/remote') {
        await this.serveFile(req, res, path.join(this.d.webDir, `${pathname.slice(1)}.html`), true);
        return;
      }
      if (pathname.startsWith('/web/')) {
        const rel = decodeSegments(pathname.slice(5));
        if (!rel) { this.send(res, 403, 'forbidden'); return; }
        await this.serveFile(req, res, path.join(this.d.webDir, ...rel), false);
        return;
      }
      if (pathname === '/api/info') {
        this.send(res, 200, JSON.stringify({ hostName: this.d.hostName, flavor: this.d.flavor, protocol: PROTOCOL_VERSION }), { 'Content-Type': 'application/json' });
        return;
      }
      if (pathname === '/api/media-items') {
        this.send(res, 200, JSON.stringify(this.lanMediaItems(String(req.headers.host ?? ''))), { 'Content-Type': 'application/json' });
        return;
      }
      if (pathname.startsWith('/media/')) {
        await this.serveMedia(req, res, raw.slice('/media'.length));
        return;
      }
      this.send(res, 404, 'not found');
    } catch (err) {
      try { this.send(res, 500, 'error'); } catch { /* socket gone */ }
      console.warn('[lan] request error:', String(err));
    }
  }

  private allowedRoots(): MediaRoots {
    const packs = new Map<string, string>();
    for (const [name, dir] of this.d.roots().packs) {
      if (this.d.flavor === 'public' && name !== 'public') continue; // a public build never serves a local-media pack
      if (name === 'local' || name === 'public') packs.set(name, dir);
    }
    return { packs, own: new Map() };
  }

  /** Pack items with variant URLs rewritten to this server's /media/... (own-media folders are never served). */
  lanMediaItems(host: string): MediaItem[] {
    const base = `http://${host}`;
    const out: MediaItem[] = [];
    const allowed = this.allowedRoots().packs;
    for (const it of this.d.mediaItems()) {
      let ok = true;
      const variants = it.variants.map((v) => {
        const m = new RegExp(`^${MEDIA_SCHEME}://(local|public)(/.*)$`).exec(v.file);
        if (!m || !allowed.has(m[1])) { ok = false; return v; }
        return { ...v, file: `${base}/media/${m[1]}${m[2]}` };
      });
      if (ok) out.push({ ...it, variants });
    }
    return out;
  }

  private async serveMedia(req: http.IncomingMessage, res: http.ServerResponse, rest: string): Promise<void> {
    // rest = "/<pack>/<rel...>" (raw, still percent-encoded)
    const m = /^\/(local|public)(\/.+)$/.exec(rest);
    if (!m) { this.send(res, 404, 'not found'); return; }
    let request: Request;
    try {
      const headers: Record<string, string> = {};
      if (typeof req.headers.range === 'string') headers.range = req.headers.range;
      request = new Request(`${MEDIA_SCHEME}://${m[1]}${m[2]}`, { method: req.method, headers });
    } catch { this.send(res, 400, 'bad request'); return; }
    const r = await handleMediaRequest(request, this.allowedRoots());
    const headers: Record<string, string> = {};
    r.headers.forEach((v, k) => { if (k.toLowerCase() !== 'access-control-allow-origin' && !k.toLowerCase().startsWith('access-control-expose')) headers[k] = v; });
    res.writeHead(r.status, headers);
    if (!r.body || req.method === 'HEAD') { res.end(); return; }
    const rs = Readable.fromWeb(r.body as never);
    res.on('close', () => rs.destroy());
    rs.on('error', () => res.destroy());
    rs.pipe(res);
  }

  private async serveFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, html: boolean): Promise<void> {
    const root = path.resolve(this.d.webDir);
    const full = path.resolve(file);
    const rel = path.relative(root, full);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) { this.send(res, 403, 'forbidden'); return; }
    let st: fs.Stats;
    try { st = await fs.promises.stat(full); } catch { this.send(res, 404, 'not found'); return; }
    if (!st.isFile()) { this.send(res, 404, 'not found'); return; }
    const ext = path.extname(full).toLowerCase();
    const type = ext === '.js' || ext === '.mjs' ? 'text/javascript; charset=utf-8' : ext === '.css' ? 'text/css; charset=utf-8' : ext === '.html' ? 'text/html; charset=utf-8' : ext === '.svg' ? 'image/svg+xml' : contentTypeFor(full);
    const headers: Record<string, string | string[]> = { 'Content-Type': type, 'Content-Length': String(st.size) };
    if (html) headers['Content-Security-Policy'] = this.cspFor(req);
    res.writeHead(200, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(full).on('error', () => res.destroy()).pipe(res);
  }

  // ---- WebSocket -----------------------------------------------------------------------------------------------

  private onUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const reject = (status: string) => { socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); socket.destroy(); };
    const wss = this.wss;
    if (!wss || !this.http) { socket.destroy(); return; }
    const ip = this.ipOf(req);
    const pathname = (req.url ?? '').split('?')[0];
    if (pathname !== WS_PATH) { reject('404 Not Found'); return; }
    const origin = req.headers.origin;
    if (typeof origin === 'string') {
      let oh = '';
      try { oh = new URL(origin).host; } catch { /* bad origin */ }
      if (oh !== req.headers.host) { reject('403 Forbidden'); return; }
    }
    if (this.pairing.lockedFor(ip) > 0) { reject('429 Too Many Requests'); return; }
    if ([...this.conns].filter((c) => c.ip === ip && !c.peer).length >= MAX_UNAUTH_PER_IP || this.conns.size >= MAX_PEERS * 2) { reject('503 Service Unavailable'); return; }
    wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, req, ip));
  }

  private onConnection(ws: WebSocket, req: http.IncomingMessage, ip: string): void {
    const conn: Conn = { ws, ip, cookieToken: this.cookieToken(req), peer: null, timer: setTimeout(() => ws.close(4401, 'hello timeout'), HELLO_TIMEOUT_MS) };
    this.conns.add(conn);
    ws.on('message', (data, isBinary) => {
      if (isBinary) { ws.close(4400, 'text only'); return; }
      const msg = parseMessage(data.toString('utf8'));
      if (!msg) { if (!conn.peer) ws.close(4400, 'bad message'); return; }
      if (!conn.peer) { this.onHello(conn, msg); return; }
      this.onPeerMessage(conn.peer, msg);
    });
    ws.on('close', () => {
      clearTimeout(conn.timer);
      this.conns.delete(conn);
      const p = conn.peer;
      if (p && this.peers.get(p.id) === p) { this.peers.delete(p.id); this.emit('peer-leave', p); }
    });
    ws.on('error', () => { /* close follows */ });
  }

  private onHello(conn: Conn, msg: PeerToHost | HostToPeer): void {
    const { ws, ip } = conn;
    if (msg.t !== 'hello') { ws.close(4401, 'hello first'); return; }
    const h: HelloMsg = msg;
    let ok = this.pairing.checkToken(h.token) || this.pairing.checkToken(conn.cookieToken);
    if (!ok && h.pin !== undefined) {
      const r = this.pairing.pair(ip, h.pin);
      if (!r.ok) { ws.close(r.reason === 'locked' ? 4429 : 4401, r.reason); return; }
      ok = true;
    }
    if (!ok) { ws.close(4401, 'unauthorized'); return; }
    if (this.peers.size >= MAX_PEERS) { ws.close(4503, 'too many peers'); return; }
    clearTimeout(conn.timer);
    const id = `p${++this.seq}`;
    const peer: Peer = {
      id, name: h.name.trim().slice(0, 60), role: h.role, addr: ip, caps: h.caps, ...(h.display ? { display: h.display } : {}),
      ...(h.app ? { app: h.app } : {}), ...(h.ids ? { ids: h.ids } : {}),
      clock: null, lastErrorMs: null, state: 'idle', connectedAt: Date.now(),
      send: (m) => { if (ws.readyState === WebSocket.OPEN) ws.send(encode(m)); },
      close: () => ws.close(1000, 'bye'),
    };
    conn.peer = peer;
    this.peers.set(id, peer);
    peer.send({ t: 'welcome', v: PROTOCOL_VERSION, peerId: id, hostName: this.d.hostName, flavor: this.d.flavor, ...appInfo() });
    if (peer.role === 'remote' && this.lastState) peer.send({ t: 'state', state: this.lastState });
    this.emit('peer-join', peer);
  }

  private onPeerMessage(peer: Peer, msg: PeerToHost | HostToPeer): void {
    if (!allowedFromPeer(peer.role, msg.t)) return;
    if (msg.t === 'ping') {
      const t1 = this.wall();
      peer.send({ t: 'pong', t0: msg.t0, t1, t2: this.wall() });
      return;
    }
    if (msg.t === 'clock') {
      peer.clock = { offsetMs: msg.offsetMs, rttMs: msg.rttMs, spreadMs: msg.spreadMs, samples: msg.samples };
      this.emit('peer-update', peer);
      return;
    }
    if (msg.t === 'remote') { this.emit('remote', peer, msg.cmd, msg.args ?? {}); return; }
    this.emit('message', peer, msg);
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** URL path -> safe segments, or null for traversal / odd characters. */
function decodeSegments(p: string): string[] | null {
  let segs: string[];
  try { segs = p.split('/').map((s) => decodeURIComponent(s)); } catch { return null; }
  if (segs.length === 0) return null;
  for (const s of segs) if (s === '' || s === '.' || s === '..' || /[\\:\0]/.test(s)) return null;
  return segs;
}
