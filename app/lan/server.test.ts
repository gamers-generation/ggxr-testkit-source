// SPDX-License-Identifier: GPL-3.0-only
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, afterAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { Flavor, MediaItem } from '../../core/types';
import { LanServer } from './server';
import { encode, PROTOCOL_VERSION, type Msg } from './protocol';

let tmp: string;
let webDir: string;
let pubDir: string;
let localDir: string;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-lan-'));
  webDir = path.join(tmp, 'web');
  pubDir = path.join(tmp, 'pub');
  localDir = path.join(tmp, 'loc');
  fs.mkdirSync(path.join(webDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(pubDir, 'sub'), { recursive: true });
  fs.mkdirSync(localDir, { recursive: true });
  fs.writeFileSync(path.join(webDir, 'client.html'), '<html>client</html>');
  fs.writeFileSync(path.join(webDir, 'remote.html'), '<html>remote</html>');
  fs.writeFileSync(path.join(webDir, 'assets', 'a.js'), 'console.log(1)');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'SECRET');
  fs.writeFileSync(path.join(pubDir, 'sub', 'clip.mp4'), Buffer.from('0123456789abcdefghij'));
  fs.writeFileSync(path.join(localDir, 'local.mp4'), Buffer.from('LOCAL-CONTENT'));
});
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const items = (): MediaItem[] => [
  { id: 'pub', title: 'pub', kind: 'video', purpose: '', tags: [], loop: false, licenseId: 'x', variants: [{ file: 'ggxr-media://public/sub/clip.mp4', codec: 'h264', mime: 'video/mp4', hdr: false, bytes: 20 }] },
  { id: 'loc', title: 'loc', kind: 'video', purpose: '', tags: [], loop: false, licenseId: 'local', variants: [{ file: 'ggxr-media://local/local.mp4', codec: 'h264', mime: 'video/mp4', hdr: false, bytes: 15 }] },
  { id: 'own', title: 'own', kind: 'video', purpose: '', tags: [], loop: false, licenseId: 'own', variants: [{ file: 'ggxr-media://own/abc/x.mp4', codec: 'h264', mime: 'video/mp4', hdr: false, bytes: 1 }] },
  { id: 'own:mine', title: 'Holiday', kind: 'video', purpose: 'own', tags: ['own'], loop: false, licenseId: 'own', variants: [{ file: 'ggxr-media://own/0123abcd/video/Holiday.mp4', codec: 'h264', mime: 'video/mp4', hdr: false, bytes: 1 }] },
];

const servers: LanServer[] = [];
function make(flavor: Flavor = 'local'): LanServer {
  const s = new LanServer({
    flavor, webDir, hostName: 'Test <PC>',
    roots: () => ({ packs: new Map([['public', pubDir], ['local', localDir]]), own: new Map([['abc', tmp]]) }),
    mediaItems: items, ips: () => ['127.0.0.1'],
  });
  servers.push(s);
  return s;
}
afterEach(async () => { for (const s of servers.splice(0)) await s.disable(); });

const base = (s: LanServer) => `http://127.0.0.1:${s.current!.port}`;
async function cookieFor(s: LanServer): Promise<string> {
  const r = await fetch(`${base(s)}/?pin=${s.current!.pin}`, { redirect: 'manual' });
  expect(r.status).toBe(302);
  const c = r.headers.get('set-cookie')!;
  expect(c).toMatch(/HttpOnly/);
  expect(c).toMatch(/SameSite=Strict/);
  return c.split(';')[0];
}
const get = (s: LanServer, p: string, cookie?: string, headers: Record<string, string> = {}) =>
  fetch(`${base(s)}${p}`, { headers: { ...(cookie ? { cookie } : {}), ...headers }, redirect: 'manual' });

function connectWs(s: LanServer, first?: Msg, headers?: Record<string, string>): Promise<{ ws: WebSocket; closeCode: Promise<number>; msgs: Msg[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${s.current!.port}/ws`, { headers });
    const msgs: Msg[] = [];
    const closeCode = new Promise<number>((res) => ws.on('close', (c) => res(c)));
    ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
    ws.on('open', () => { if (first) ws.send(encode(first)); resolve({ ws, closeCode, msgs }); });
    ws.on('error', reject);
  });
}
const hello = (extra: Record<string, unknown>): Msg => ({ t: 'hello', v: PROTOCOL_VERSION, name: 'x', role: 'browser-client', caps: [], ...extra }) as Msg;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const c = net.connect(port, '127.0.0.1');
    c.once('connect', () => { c.destroy(); resolve(true); });
    c.once('error', () => resolve(false));
  });
}

describe('LAN server', () => {
  it('is off until enabled and the port really closes on disable', async () => {
    const s = make();
    expect(s.enabled).toBe(false);
    const info = await s.enable({ port: 0 });
    expect(await canConnect(info.port)).toBe(true);
    expect(info.pin).toMatch(/^\d{6}$/);
    expect(info.ips).toEqual(['127.0.0.1']);
    const conn = await connectWs(s, hello({ pin: info.pin }));
    await wait(100);
    await s.disable();
    expect(await conn.closeCode).toBeTypeOf('number');
    expect(await canConnect(info.port)).toBe(false);
    expect(s.enabled).toBe(false);
  });
  it('moves to the next free port when busy and regenerates the PIN', async () => {
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, '0.0.0.0', () => r()));
    const busy = (blocker.address() as net.AddressInfo).port;
    const s = make();
    const a = await s.enable({ port: busy });
    expect(a.port).toBeGreaterThan(busy);
    await s.disable();
    const b = await s.enable({ port: busy });
    expect(b.pin).not.toBe(a.pin);
    await new Promise<void>((r) => blocker.close(() => r()));
  });
  it('answers 401 without a PIN or token, everywhere', async () => {
    const s = make();
    await s.enable({ port: 0 });
    for (const p of ['/', '/client', '/remote', '/web/assets/a.js', '/api/info', '/api/media-items', '/media/public/sub/clip.mp4', '/nothing']) {
      const r = await get(s, p);
      expect(r.status, p).toBe(401);
    }
    expect((await get(s, '/', 'ggxr_lan=forged')).status).toBe(401);
    expect((await get(s, '/?pin=000000' + (s.current!.pin === '000000' ? '1' : ''))).status).toBe(401);
  });
  it('pairs with ?pin= and with POST /pair, then serves the web client files', async () => {
    const s = make();
    await s.enable({ port: 0 });
    const cookie = await cookieFor(s);
    expect((await get(s, '/', cookie)).status).toBe(200);
    expect(await (await get(s, '/', cookie)).text()).toContain('Test &#60;PC&#62;');
    expect(await (await get(s, '/client', cookie)).text()).toBe('<html>client</html>');
    expect(await (await get(s, '/remote', cookie)).text()).toBe('<html>remote</html>');
    const js = await get(s, '/web/assets/a.js', cookie);
    expect(js.headers.get('content-type')).toContain('javascript');
    const csp = (await get(s, '/client', cookie)).headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'self'");
    const r = await fetch(`${base(s)}/pair`, { method: 'POST', body: JSON.stringify({ pin: s.current!.pin }), headers: { 'content-type': 'application/json' } });
    expect(r.status).toBe(200);
    const { token } = (await r.json()) as { token: string };
    expect((await fetch(`${base(s)}/api/info`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
  });
  it('locks an IP out after 5 wrong PINs for 60 s', async () => {
    const s = make();
    await s.enable({ port: 0 });
    const wrong = s.current!.pin === '111111' ? '222222' : '111111';
    for (let i = 0; i < 4; i++) expect((await get(s, `/?pin=${wrong}`)).status).toBe(401);
    expect((await get(s, `/?pin=${wrong}`)).status).toBe(429);
    const right = await get(s, `/?pin=${s.current!.pin}`);
    expect(right.status).toBe(429);
    expect(right.headers.get('retry-after')).toBeTruthy();
    // the WebSocket door is shut as well
    await expect(connectWs(s, hello({ pin: s.current!.pin }))).rejects.toBeTruthy();
  });
  it('refuses path traversal and serves nothing outside the web dir and pack roots', async () => {
    const s = make();
    await s.enable({ port: 0 });
    const cookie = await cookieFor(s);
    const raw = (p: string) => new Promise<number>((resolve) => {
      const c = net.connect(s.current!.port, '127.0.0.1', () => c.write(`GET ${p} HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nConnection: close\r\n\r\n`));
      let data = '';
      c.on('data', (d) => { data += d.toString(); });
      c.on('close', () => resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(data)?.[1] ?? 0)));
    });
    for (const p of [
      '/web/../secret.txt', '/web/%2e%2e/secret.txt', '/web/..%2fsecret.txt', '/web/assets/..%5c..%5csecret.txt', '/web//etc/passwd',
      '/media/public/../secret.txt', '/media/public/%2e%2e/%2e%2e/secret.txt', '/media/public/sub/..%2f..%2fsecret.txt', '/media/own/abc/x.mp4', '/media/other/x', '/media/public/', '/media/public',
      '/package.json', '/api/../secret.txt',
    ]) {
      const code = await raw(p);
      expect(code, p).toBeGreaterThanOrEqual(400);
      expect(code, p).not.toBe(200);
    }
    // sanity: the same raw path style works for a legitimate file
    expect(await raw('/media/public/sub/clip.mp4')).toBe(200);
  });
  it('serves media with Range (206), HEAD, and 416', async () => {
    const s = make();
    await s.enable({ port: 0 });
    const cookie = await cookieFor(s);
    const full = await get(s, '/media/public/sub/clip.mp4', cookie);
    expect(full.status).toBe(200);
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(full.headers.get('access-control-allow-origin')).toBeNull();
    expect(await full.text()).toBe('0123456789abcdefghij');
    const part = await get(s, '/media/public/sub/clip.mp4', cookie, { range: 'bytes=5-9' });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 5-9/20');
    expect(await part.text()).toBe('56789');
    const tail = await get(s, '/media/public/sub/clip.mp4', cookie, { range: 'bytes=-4' });
    expect(await tail.text()).toBe('ghij');
    expect((await get(s, '/media/public/sub/clip.mp4', cookie, { range: 'bytes=99-' })).status).toBe(416);
    expect((await fetch(`${base(s)}/media/public/sub/clip.mp4`, { method: 'HEAD', headers: { cookie } })).status).toBe(200);
    expect((await fetch(`${base(s)}/media/public/sub/clip.mp4`, { method: 'POST', headers: { cookie } })).status).toBe(405);
    expect((await get(s, '/media/public/sub/missing.mp4', cookie)).status).toBe(404);
  });
  it('a public build never serves a local-media pack, nor lists it', async () => {
    const s = make('public');
    await s.enable({ port: 0 });
    const cookie = await cookieFor(s);
    expect((await get(s, '/media/local/local.mp4', cookie)).status).toBeGreaterThanOrEqual(400);
    expect((await get(s, '/media/public/sub/clip.mp4', cookie)).status).toBe(200);
    const list = (await (await get(s, '/api/media-items', cookie, { host: `127.0.0.1:${s.current!.port}` })).json()) as MediaItem[];
    expect(list.map((i) => i.id)).toEqual(['pub']);
    expect(list[0].variants[0].file).toBe(`http://127.0.0.1:${s.current!.port}/media/public/sub/clip.mp4`);
  });
  it('a local-media build serves the local pack to paired peers only, and never own-media', async () => {
    const s = make('local');
    await s.enable({ port: 0 });
    expect((await get(s, '/media/local/local.mp4')).status).toBe(401);
    const cookie = await cookieFor(s);
    expect(await (await get(s, '/media/local/local.mp4', cookie)).text()).toBe('LOCAL-CONTENT');
    const list = (await (await get(s, '/api/media-items', cookie)).json()) as MediaItem[];
    expect(list.map((i) => i.id).sort()).toEqual(['loc', 'pub']);
    // "My media" is not reachable by any path, even for a paired peer.
    for (const p of ['/media/own/0123abcd/video/Holiday.mp4', '/media/public/../own/0123abcd/video/Holiday.mp4']) {
      expect((await get(s, p, cookie)).status).toBeGreaterThanOrEqual(400);
    }
  });
  it('WebSocket: no credentials closes, a wrong PIN closes, a PIN or the cookie pairs', async () => {
    const s = make();
    const info = await s.enable({ port: 0 });
    const none = await connectWs(s, hello({}));
    expect(await none.closeCode).toBe(4401);
    const bad = await connectWs(s, hello({ pin: info.pin === '000000' ? '000001' : '000000' }));
    expect(await bad.closeCode).toBe(4401);
    const early = await connectWs(s, { t: 'ping', t0: 1 });
    expect(await early.closeCode).toBe(4401);
    const garbage = await connectWs(s);
    garbage.ws.send('not json');
    expect(await garbage.closeCode).toBe(4400);

    const ok = await connectWs(s, hello({ pin: info.pin, name: 'Phone' }));
    await wait(150);
    expect(ok.msgs[0]).toMatchObject({ t: 'welcome', flavor: 'local', hostName: 'Test <PC>' });
    expect(s.peerList()).toHaveLength(1);
    ok.ws.send(encode({ t: 'ping', t0: 5 }));
    await wait(150);
    const pong = ok.msgs.find((m) => m.t === 'pong') as { t0: number; t1: number; t2: number };
    expect(pong.t0).toBe(5);
    expect(pong.t2).toBeGreaterThanOrEqual(pong.t1);
    ok.ws.close();

    const cookie = await cookieFor(s);
    const viaCookie = await connectWs(s, hello({}), { cookie });
    await wait(150);
    expect(viaCookie.msgs[0]).toMatchObject({ t: 'welcome' });
  });
  it('WebSocket: a cross-site Origin is refused', async () => {
    const s = make();
    const info = await s.enable({ port: 0 });
    await expect(connectWs(s, hello({ pin: info.pin }), { origin: 'http://evil.example' })).rejects.toBeTruthy();
  });
  it('relays remote commands and publishes state to remotes only', async () => {
    const s = make();
    const info = await s.enable({ port: 0 });
    const seen: Array<[string, unknown]> = [];
    s.on('remote', (_p, cmd, args) => seen.push([cmd, args]));
    const remote = await connectWs(s, hello({ pin: info.pin, role: 'remote', name: 'Phone remote' }));
    const client = await connectWs(s, hello({ pin: info.pin, role: 'browser-client' }));
    await wait(150);
    remote.ws.send(encode({ t: 'remote', cmd: 'open', args: { testId: 'a' } }));
    client.ws.send(encode({ t: 'remote', cmd: 'open', args: { testId: 'a' } })); // a client may not send remote commands
    s.publishState({ tests: [{ id: 'a', title: 'A', group: 'g' }] });
    await wait(200);
    expect(seen).toEqual([['open', { testId: 'a' }]]);
    expect(remote.msgs.some((m) => m.t === 'state')).toBe(true);
    expect(client.msgs.some((m) => m.t === 'state')).toBe(false);
  });
});
