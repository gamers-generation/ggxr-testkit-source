// SPDX-License-Identifier: GPL-3.0-only
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contentTypeFor, handleMediaRequest, ownUrl, packUrl, parseRange, resolveMediaUrl, type MediaRoots } from './media-protocol';

let tmp: string;
let packDir: string;
let ownDir: string;
let outside: string;
let localDir: string;
const DATA = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
let roots: MediaRoots;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-proto-'));
  packDir = path.join(tmp, 'pack');
  ownDir = path.join(tmp, 'own');
  outside = path.join(tmp, 'secret.txt');
  localDir = path.join(tmp, 'loc');
  fs.mkdirSync(localDir);
  fs.writeFileSync(path.join(localDir, 'p.mp4'), 'local-bytes');
  fs.mkdirSync(path.join(packDir, 'video'), { recursive: true });
  fs.mkdirSync(ownDir);
  fs.writeFileSync(path.join(packDir, 'video', 'a b.mp4'), DATA);
  fs.writeFileSync(path.join(ownDir, 'song.mp3'), DATA);
  fs.writeFileSync(outside, 'secret');
  fs.writeFileSync(path.join(packDir, 'only-public.txt'), 'pub');
  roots = { packs: new Map([['public', packDir], ['local', localDir]]), own: new Map([['abc123', ownDir]]) };
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('resolveMediaUrl', () => {
  it('resolves pack and own files, including percent-encoded names', () => {
    expect(resolveMediaUrl('ggxr-media://public/video/a%20b.mp4', roots)).toBe(path.join(packDir, 'video', 'a b.mp4'));
    expect(resolveMediaUrl(packUrl('public', 'video/a b.mp4'), roots)).toBe(path.join(packDir, 'video', 'a b.mp4'));
    expect(resolveMediaUrl(ownUrl('abc123', 'song.mp3'), roots)).toBe(path.join(ownDir, 'song.mp3'));
  });
  it('rejects traversal in every encoding', () => {
    for (const u of [
      'ggxr-media://public/video%5C..%5Csecret.txt',
      'ggxr-media://public/video/%2e%2e%2f%2e%2e%2fsecret.txt', 'ggxr-media://public/video%5C..%5C..%5Csecret.txt',
      'ggxr-media://public/C:/Windows/win.ini', 'ggxr-media://public//etc/passwd', 'ggxr-media://public/a%00.mp4',
      'ggxr-media://own/abc123/../secret.txt',
    ]) expect(resolveMediaUrl(u, roots), u).toBeNull();
  });
  it('dot segments the URL parser normalises can never escape the root', () => {
    for (const u of ['ggxr-media://public/../secret.txt', 'ggxr-media://public/%2e%2e/secret.txt', 'ggxr-media://public/video/../../secret.txt', 'ggxr-media://own/abc123/../../secret.txt']) {
      const r = resolveMediaUrl(u, roots);
      expect(r === null || r.startsWith(packDir + path.sep) || r.startsWith(ownDir + path.sep), u).toBe(true);
      expect(r).not.toBe(outside);
    }
  });
  it('rejects unknown hosts, unknown own hashes, empty paths, other schemes, and a missing pack', () => {
    expect(resolveMediaUrl('ggxr-media://evil/video/a.mp4', roots)).toBeNull();
    expect(resolveMediaUrl('ggxr-media://own/nope/song.mp3', roots)).toBeNull();
    expect(resolveMediaUrl('ggxr-media://public/', roots)).toBeNull();
    expect(resolveMediaUrl('ggxr-media://own/abc123', roots)).toBeNull();
    expect(resolveMediaUrl('file:///etc/passwd', roots)).toBeNull();
    expect(resolveMediaUrl('ggxr-media://public/video/a.mp4', { packs: new Map(), own: new Map() })).toBeNull();
    expect(resolveMediaUrl('not a url', roots)).toBeNull();
  });
  it('rejects a symlink that leaves the root (when the OS allows creating one)', () => {
    const link = path.join(packDir, 'link.txt');
    try { fs.symlinkSync(outside, link); } catch { return; }
    expect(resolveMediaUrl('ggxr-media://public/link.txt', roots, (p) => fs.realpathSync(p))).toBeNull();
  });
});

describe('per-pack resolution', () => {
  it('each pack host resolves only inside its own root', () => {
    expect(resolveMediaUrl('ggxr-media://local/p.mp4', roots)).toBe(path.join(localDir, 'p.mp4'));
    expect(resolveMediaUrl('ggxr-media://public/only-public.txt', roots)).toBe(path.join(packDir, 'only-public.txt'));
    expect(resolveMediaUrl('ggxr-media://local/only-public.txt', roots)).toBe(path.join(localDir, 'only-public.txt'));
    expect(fs.existsSync(path.join(localDir, 'only-public.txt'))).toBe(false);
  });
  it("the old host name 'private' still resolves to the local pack", () => {
    expect(resolveMediaUrl('ggxr-media://private/p.mp4', roots)).toBe(path.join(localDir, 'p.mp4'));
    expect(resolveMediaUrl('ggxr-media://private/p.mp4', { packs: new Map([['public', packDir]]), own: new Map() })).toBeNull();
  });
  it('a public-only configuration has no local host at all', () => {
    const pubOnly: MediaRoots = { packs: new Map([['public', packDir]]), own: new Map() };
    expect(resolveMediaUrl('ggxr-media://local/p.mp4', pubOnly)).toBeNull();
    expect(resolveMediaUrl('ggxr-media://pack/p.mp4', pubOnly)).toBeNull();
  });
  it('serves local bytes only via the local host', async () => {
    const ok = await handleMediaRequest(new Request('ggxr-media://local/p.mp4'), roots);
    expect(await ok.text()).toBe('local-bytes');
    const no = await handleMediaRequest(new Request('ggxr-media://public/p.mp4'), roots);
    expect(no.status).toBe(404);
  });
});

describe('parseRange', () => {
  it('parses start-end, open end and suffix ranges', () => {
    expect(parseRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=500-', 1000)).toEqual({ start: 500, end: 999 });
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 });
  });
  it('flags unsatisfiable ranges and ignores unsupported ones', () => {
    expect(parseRange('bytes=1000-', 1000)).toBe('invalid');
    expect(parseRange('bytes=50-10', 1000)).toBe('invalid');
    expect(parseRange('bytes=-0', 1000)).toBe('invalid');
    expect(parseRange('bytes=0-1,5-9', 1000)).toBeNull();
    expect(parseRange('items=0-1', 1000)).toBeNull();
    expect(parseRange(null, 1000)).toBeNull();
    expect(parseRange('bytes=0-', 0)).toBe('invalid');
  });
});

describe('contentTypeFor', () => {
  it('maps media extensions', () => {
    expect(contentTypeFor('a.MP4')).toBe('video/mp4');
    expect(contentTypeFor('a.webm')).toBe('video/webm');
    expect(contentTypeFor('a.mkv')).toBe('video/x-matroska');
    expect(contentTypeFor('a.wav')).toBe('audio/wav');
    expect(contentTypeFor('a.opus')).toBe('audio/ogg');
    expect(contentTypeFor('a.xyz')).toBe('application/octet-stream');
  });
});

describe('handleMediaRequest', () => {
  const get = (url: string, headers: Record<string, string> = {}, method = 'GET') => handleMediaRequest(new Request(url, { method, headers }), roots);
  it('serves a whole file with 200, type, length and Accept-Ranges', async () => {
    const r = await get('ggxr-media://public/video/a%20b.mp4');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('video/mp4');
    expect(r.headers.get('content-length')).toBe('1000');
    expect(r.headers.get('accept-ranges')).toBe('bytes');
    expect(Buffer.from(await r.arrayBuffer()).equals(DATA)).toBe(true);
  });
  it('serves 206 with Content-Range and the exact bytes', async () => {
    const r = await get('ggxr-media://public/video/a%20b.mp4', { Range: 'bytes=100-199' });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe('bytes 100-199/1000');
    expect(r.headers.get('content-length')).toBe('100');
    expect(Buffer.from(await r.arrayBuffer()).equals(DATA.subarray(100, 200))).toBe(true);
    const tail = await get('ggxr-media://public/video/a%20b.mp4', { Range: 'bytes=-10' });
    expect(Buffer.from(await tail.arrayBuffer()).equals(DATA.subarray(990))).toBe(true);
    const open = await get('ggxr-media://own/abc123/song.mp3', { Range: 'bytes=990-' });
    expect(open.status).toBe(206);
    expect(open.headers.get('content-type')).toBe('audio/mpeg');
  });
  it('416 for an unsatisfiable range, 404 for missing, 403 for traversal, 405 for POST', async () => {
    const bad = await get('ggxr-media://public/video/a%20b.mp4', { Range: 'bytes=5000-' });
    expect(bad.status).toBe(416);
    expect(bad.headers.get('content-range')).toBe('bytes */1000');
    expect((await get('ggxr-media://public/video/none.mp4')).status).toBe(404);
    expect((await get('ggxr-media://public/video%5C..%5Csecret.txt')).status).toBe(403);
    expect((await get('ggxr-media://public/video/a%20b.mp4', {}, 'POST')).status).toBe(405);
  });
  it('HEAD returns headers without a body', async () => {
    const r = await get('ggxr-media://public/video/a%20b.mp4', {}, 'HEAD');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-length')).toBe('1000');
    expect((await r.arrayBuffer()).byteLength).toBe(0);
  });
});
