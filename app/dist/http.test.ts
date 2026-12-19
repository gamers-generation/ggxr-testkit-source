// SPDX-License-Identifier: GPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DistError, createHttp } from './http';
import { FakeServer, buildPack, rnd, testHttp, tmpDir } from './test-util';

let srv: FakeServer;
let dir: string;
beforeEach(async () => { srv = await new FakeServer().start(); dir = tmpDir(); });
afterEach(async () => { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

const withPack = (): { name: string; data: Buffer } => {
  const data = rnd(300_000);
  const pack = buildPack('public', '1', { 'video/a.bin': data });
  srv.releases = [{ tag: 't1', pack }];
  return { name: 'video__a.bin', data };
};

describe('http client', () => {
  it('sends a plain user agent and no cookies or credentials', async () => {
    const { name } = withPack();
    await testHttp(srv).getJson(`${srv.base}/repos/ggtest/ggxr-media/releases`);
    await testHttp(srv).download(`${srv.base}/dl/t1/${name}`, path.join(dir, 'a'));
    for (const h of srv.hits) { expect(h.ua).toBe('GGXR-Test-Kit/test'); expect(h.cookie).toBe(false); expect(h.auth).toBe(false); }
  });

  it('resumes after a mid-stream cut and produces the exact bytes', async () => {
    const { name, data } = withPack();
    srv.cutOnce.add(name);
    const c = testHttp(srv);
    const dest = path.join(dir, 'a.partial');
    await expect(c.download(`${srv.base}/dl/t1/${name}`, dest)).rejects.toBeInstanceOf(DistError);
    const have = fs.statSync(dest).size;
    expect(have).toBeGreaterThan(0);
    expect(have).toBeLessThan(data.length);
    const r = await c.download(`${srv.base}/dl/t1/${name}`, dest);
    expect(r.size).toBe(data.length);
    expect(fs.readFileSync(dest).equals(data)).toBe(true);
    expect(srv.hitsFor(name).map((h) => h.range)).toEqual([undefined, `bytes=${have}-`]);
  });

  it('starts over when the server ignores Range (200)', async () => {
    const { name, data } = withPack();
    srv.ignoreRange = true;
    const dest = path.join(dir, 'a.partial');
    fs.writeFileSync(dest, data.subarray(0, 1000));
    await testHttp(srv).download(`${srv.base}/dl/t1/${name}`, dest);
    expect(fs.readFileSync(dest).equals(data)).toBe(true);
  });

  it('416 is complete only when the size matches', async () => {
    const { name, data } = withPack();
    const dest = path.join(dir, 'a.partial');
    fs.writeFileSync(dest, data);
    const ok = await testHttp(srv).download(`${srv.base}/dl/t1/${name}`, dest, { expectedSize: data.length });
    expect(ok.size).toBe(data.length);
    // A partial larger than expected is not complete: the partial is dropped so the next try starts again.
    fs.writeFileSync(dest, Buffer.concat([data, Buffer.from('xx')]));
    await expect(testHttp(srv).download(`${srv.base}/dl/t1/${name}`, dest, { expectedSize: data.length })).rejects.toMatchObject({ kind: 'http', status: 416 });
    expect(fs.existsSync(dest)).toBe(false);
  });

  it('times out when the server stops sending', async () => {
    const { name } = withPack();
    srv.stall.add(name);
    await expect(testHttp(srv, 200).download(`${srv.base}/dl/t1/${name}`, path.join(dir, 'a'))).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('cancel rejects with an abort', async () => {
    const { name } = withPack();
    srv.stall.add(name);
    const ac = new AbortController();
    const p = testHttp(srv).download(`${srv.base}/dl/t1/${name}`, path.join(dir, 'a'), { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('follows redirects inside the allowlist, at most 5', async () => {
    const { name, data } = withPack();
    const c = testHttp(srv);
    const ok = await c.download(`${srv.base}/hop/5/dl/t1/${name}`, path.join(dir, 'a'));
    expect(ok.size).toBe(data.length);
    await expect(c.download(`${srv.base}/hop/6/dl/t1/${name}`, path.join(dir, 'b'))).rejects.toMatchObject({ kind: 'blocked' });
  });

  it('refuses a redirect to a host that is not allowed, without contacting it', async () => {
    const { name } = withPack();
    let other = 0;
    const evil = http.createServer((_q, r) => { other++; r.end('x'); });
    await new Promise<void>((r) => evil.listen(0, '127.0.0.1', () => r()));
    srv.redirectTo = `http://127.0.0.1:${(evil.address() as AddressInfo).port}/steal`;
    try {
      await expect(testHttp(srv).download(`${srv.base}/dl/t1/${name}`, path.join(dir, 'a'))).rejects.toMatchObject({ kind: 'blocked' });
      expect(other).toBe(0);
    } finally { evil.close(); }
  });

  it('refuses the first request when the host is not allowed', async () => {
    const c = createHttp({ allow: () => false, userAgent: 'x' });
    await expect(c.getJson(`${srv.base}/repos/a/b/releases`)).rejects.toMatchObject({ kind: 'blocked' });
    expect(srv.hits.length).toBe(0);
  });
});
