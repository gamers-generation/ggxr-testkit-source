// SPDX-License-Identifier: GPL-3.0-only
// @vitest-environment node
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { startServer, naturalCompare } from './fake-release-server.mjs';

let root, srv, data;
const tmps = [];
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-frs-'));
  tmps.push(root);
  data = crypto.randomBytes(200_000);
  for (const tag of ['v2026.9.1', 'v2026.12.1', 'v2026.10.1']) {
    fs.mkdirSync(path.join(root, 'packs', tag), { recursive: true });
    fs.writeFileSync(path.join(root, 'packs', tag, 'a.bin'), data);
    fs.writeFileSync(path.join(root, 'packs', tag, 'b.bin'), data);
  }
  fs.writeFileSync(path.join(root, 'packs', 'v2026.12.1', 'release.json'), JSON.stringify({ name: 'Dec', body: 'notes', prerelease: true }));
  fs.writeFileSync(path.join(root, 'secret.txt'), 'top secret');
});
afterEach(async () => { await srv?.close(); srv = undefined; while (tmps.length) fs.rmSync(tmps.pop(), { recursive: true, force: true }); });

/** Raw request that does not follow redirects and reports short bodies instead of throwing. */
function get(url, { method = 'GET', range } = {}) {
  return new Promise((resolve) => {
    const req = http.request(url, { method, headers: range ? { Range: range } : {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', () => {});
      res.on('close', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), aborted: !res.complete }));
    });
    req.on('error', () => resolve({ status: 0, headers: {}, body: Buffer.alloc(0), aborted: true }));
    req.end();
  });
}
const dl = (name, tag = 'v2026.10.1') => `/ggtest/packs/releases/download/${tag}/${name}`;

describe('fake release server', () => {
  it('lists releases newest first with GitHub-shaped fields, and latest skips prereleases', async () => {
    srv = await startServer({ root });
    const list = JSON.parse((await get(`${srv.url}/repos/ggtest/packs/releases`)).body.toString());
    expect(list.map((r) => r.tag_name)).toEqual(['v2026.12.1', 'v2026.10.1', 'v2026.9.1']);
    const r = list[0];
    expect(r).toMatchObject({ name: 'Dec', body: 'notes', prerelease: true });
    expect(r.html_url).toBe(`${srv.url}/ggtest/packs/releases/tag/v2026.12.1`);
    expect(r.assets.map((a) => a.name).sort()).toEqual(['a.bin', 'b.bin']);
    expect(r.assets[0]).toMatchObject({ size: 200_000, content_type: 'application/octet-stream' });
    expect(r.assets[0].browser_download_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/ggtest\/packs\/releases\/download\/v2026\.12\.1\//);
    expect(typeof list[1].published_at).toBe('string');
    const latest = JSON.parse((await get(`${srv.url}/repos/ggtest/packs/releases/latest`)).body.toString());
    expect(latest.tag_name).toBe('v2026.10.1');
    const page = await get(r.html_url);
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toMatch(/html/);
    expect((await get(`${srv.url}/repos/ggtest/nope/releases`)).status).toBe(404);
    expect((await get(`${srv.url}/repos/other/packs/releases`)).status).toBe(404);
  });

  it('latest is 404 JSON when there is no stable release', async () => {
    fs.rmSync(path.join(root, 'packs', 'v2026.9.1'), { recursive: true });
    fs.rmSync(path.join(root, 'packs', 'v2026.10.1'), { recursive: true });
    srv = await startServer({ root });
    const r = await get(`${srv.url}/repos/ggtest/packs/releases/latest`);
    expect(r.status).toBe(404);
    expect(JSON.parse(r.body.toString())).toHaveProperty('message');
  });

  it('redirects then serves bytes, ranges, HEAD, 416', async () => {
    srv = await startServer({ root });
    const red = await get(srv.url + dl('a.bin'));
    expect(red.status).toBe(302);
    expect(red.headers.location).toBe(`${srv.url}/_objects/packs/v2026.10.1/a.bin`);
    const full = await get(red.headers.location);
    expect(full.status).toBe(200);
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(full.headers['content-length']).toBe('200000');
    expect(full.body.equals(data)).toBe(true);
    const tail = await get(red.headers.location, { range: 'bytes=150000-' });
    expect(tail.status).toBe(206);
    expect(tail.headers['content-range']).toBe('bytes 150000-199999/200000');
    expect(tail.body.equals(data.subarray(150000))).toBe(true);
    const mid = await get(red.headers.location, { range: 'bytes=10-19' });
    expect(mid.status).toBe(206);
    expect(mid.body.equals(data.subarray(10, 20))).toBe(true);
    expect((await get(red.headers.location, { range: 'bytes=200000-' })).status).toBe(416);
    const head = await get(red.headers.location, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers['content-length']).toBe('200000');
    expect(head.body.length).toBe(0);
    expect((await get(srv.url + dl('missing.bin'))).status).toBe(404);
  });

  it('--cut cuts once, then a Range resume completes', async () => {
    srv = await startServer({ root, cut: ['a.bin:70000'] });
    const url = `${srv.url}/_objects/packs/v2026.10.1/a.bin`;
    const first = await get(url);
    expect(first.aborted).toBe(true);
    expect(first.body.length).toBe(70000);
    const rest = await get(url, { range: `bytes=${first.body.length}-` });
    expect(rest.status).toBe(206);
    expect(Buffer.concat([first.body, rest.body]).equals(data)).toBe(true);
    const again = await get(url);
    expect(again.aborted).toBe(false);
    expect(again.body.equals(data)).toBe(true);
    expect((await get(`${srv.url}/_objects/packs/v2026.10.1/b.bin`)).body.equals(data)).toBe(true);
  });

  it('--corrupt flips one byte on the first full download only', async () => {
    srv = await startServer({ root, corrupt: ['a.bin'] });
    const url = `${srv.url}/_objects/packs/v2026.10.1/a.bin`;
    const bad = await get(url);
    expect(bad.body.length).toBe(data.length);
    const diffs = [...bad.body].reduce((n, b, i) => n + (b !== data[i] ? 1 : 0), 0);
    expect(diffs).toBe(1);
    expect(bad.body[100_000]).not.toBe(data[100_000]);
    expect((await get(url)).body.equals(data)).toBe(true);
  });

  it('--slow throttles bodies', async () => {
    srv = await startServer({ root, slow: 400_000 });
    const t0 = Date.now();
    const r = await get(`${srv.url}/_objects/packs/v2026.10.1/a.bin`);
    expect(r.body.equals(data)).toBe(true);
    expect(Date.now() - t0).toBeGreaterThan(300);
  });

  it('rejects traversal attempts', async () => {
    srv = await startServer({ root });
    const paths = [
      '/_objects/packs/v2026.10.1/..%2F..%2Fsecret.txt', '/_objects/packs/..%2Fsecret.txt/x', '/_objects/../secret.txt',
      '/_objects/packs/v2026.10.1/%2e%2e/%2e%2e/secret.txt', '/_objects/packs/v2026.10.1/..%5C..%5Csecret.txt',
      '/_objects/packs/v2026.10.1/C%3A%5Cwindows%5Cwin.ini', '/_objects/packs/v2026.10.1/%2Fetc%2Fpasswd', '/_objects//packs/v2026.10.1/a.bin',
      '/_objects/packs/v2026.10.1/a.bin%00', '/ggtest/packs/releases/download/v2026.10.1/..%2F..%2Fsecret.txt',
    ];
    for (const p of paths) {
      const r = await get(srv.url + p);
      expect([400, 404], p).toContain(r.status);
      expect(r.body.toString()).not.toContain('top secret');
    }
  });

  it('logs every request to memory, /_log and the jsonl file', async () => {
    const logFile = path.join(root, 'log.jsonl');
    srv = await startServer({ root, log: logFile });
    await get(`${srv.url}/repos/ggtest/packs/releases`);
    await get(`${srv.url}/_objects/packs/v2026.10.1/a.bin`, { range: 'bytes=5-9' });
    await get(`${srv.url}/nothing`);
    const api = JSON.parse((await get(`${srv.url}/_log`)).body.toString());
    expect(api).toHaveLength(3);
    expect(api[1]).toMatchObject({ method: 'GET', url: '/_objects/packs/v2026.10.1/a.bin', range: 'bytes=5-9', status: 206, bytes: 5 });
    expect(api[2].status).toBe(404);
    expect(typeof api[0].t).toBe('string');
    const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines[0].url).toBe('/repos/ggtest/packs/releases');
    expect(srv.log.length).toBe(4);
  });

  it('binds to 127.0.0.1 only', async () => {
    srv = await startServer({ root });
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const port = Number(new URL(srv.url).port);
    const other = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
    if (other) {
      const r = await new Promise((resolve) => {
        const req = http.get({ host: other.address, port, timeout: 1500 }, () => resolve('connected'));
        req.on('error', () => resolve('refused'));
        req.on('timeout', () => { req.destroy(); resolve('refused'); });
      });
      expect(r).toBe('refused');
    }
  });

  it('natural compare sorts tags like versions', () => {
    expect(['v1.10.0', 'v1.2.0', 'v1.9.0'].sort(naturalCompare)).toEqual(['v1.2.0', 'v1.9.0', 'v1.10.0']);
  });
});
