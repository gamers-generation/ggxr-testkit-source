// SPDX-License-Identifier: GPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverPack } from '../media-pack';
import { realFs } from '../media-state';
import { readPackMeta } from './finalize';
import { installPack } from './installer';
import { verifyPack } from './verify';
import { FakeServer, buildPack, instant, releaseOf, rnd, testHttp, tmpDir, type BuiltPack } from './test-util';
import type { Progress } from './util';

let srv: FakeServer;
let dir: string;
beforeEach(async () => { srv = await new FakeServer().start(); dir = tmpDir(); });
afterEach(async () => { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

const discovered = (flavor: 'public' | 'local' = 'public') => discoverPack({ flavor, userDir: dir }, realFs).pack;
const install = (pack: BuiltPack, extra: Partial<Parameters<typeof installPack>[0]> = {}, tag = 't1', flavor: 'public' | 'local' = 'public') =>
  installPack({ http: testHttp(srv), release: releaseOf(pack, srv, tag), buildFlavor: flavor, targetDir: dir, delay: instant, ...extra });
const onDisk = (rel: string): Buffer => fs.readFileSync(path.join(dir, rel));

describe('installPack', () => {
  it('installs a pack, then discovery finds it, with metadata and the checksum list', async () => {
    const a = rnd(50_000);
    const pack = buildPack('public', '2026.12.01', { 'video/a.bin': a, 'audio/b.bin': rnd(9_000) });
    srv.releases = [{ tag: 't1', pack }];
    const res = await install(pack);
    expect(res).toMatchObject({ version: '2026.12.01', files: 3, reusedFiles: 0 });
    expect(onDisk('video/a.bin').equals(a)).toBe(true);
    expect(discovered()?.manifest.items.length).toBe(1);
    expect(readPackMeta(dir)).toMatchObject({ pack: 'public', version: '2026.12.01', source: 'download' });
    expect(fs.existsSync(path.join(dir, '.pack-manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, '.download'))).toBe(false);
  });

  it('reports throttled progress that ends at the full size', async () => {
    const pack = buildPack('public', '1', { 'video/a.bin': rnd(400_000) });
    srv.releases = [{ tag: 't1', pack }];
    const events: Progress[] = [];
    await install(pack, { onProgress: (p) => events.push(p) });
    expect(events.length).toBeGreaterThan(1);
    expect(events.length).toBeLessThan(40);
    const last = events[events.length - 1];
    expect(last.doneBytes).toBe(pack.manifest.totalBytes);
    expect(last.totalBytes).toBe(pack.manifest.totalBytes);
    for (let i = 1; i < events.length; i++) expect(events[i].doneBytes).toBeGreaterThanOrEqual(events[i - 1].doneBytes - 1);
  });

  it('resumes after a mid-stream cut and installs the exact bytes', async () => {
    const a = rnd(300_000);
    const pack = buildPack('public', '1', { 'video/a.bin': a });
    srv.releases = [{ tag: 't1', pack }];
    srv.cutOnce.add('video__a.bin');
    await install(pack);
    expect(onDisk('video/a.bin').equals(a)).toBe(true);
    const ranges = srv.hitsFor('/dl/t1/video__a.bin').map((h) => h.range);
    expect(ranges.length).toBe(2);
    expect(ranges[0]).toBeUndefined();
    expect(ranges[1]).toMatch(/^bytes=\d+-$/);
  });

  it('fetches a corrupted part again', async () => {
    const a = rnd(100_000);
    const pack = buildPack('public', '1', { 'video/a.bin': a });
    srv.releases = [{ tag: 't1', pack }];
    srv.corruptOnce.add('video__a.bin');
    await install(pack);
    expect(onDisk('video/a.bin').equals(a)).toBe(true);
    expect(srv.hitsFor('/dl/t1/video__a.bin').length).toBe(2);
  });

  it('a part that is always corrupt fails after 2 retries and leaves nothing in place', async () => {
    const pack = buildPack('public', '1', { 'video/a.bin': rnd(100_000) });
    srv.releases = [{ tag: 't1', pack }];
    srv.alwaysCorrupt.add('video__a.bin');
    await expect(install(pack)).rejects.toThrow(/video__a\.bin failed its checksum 3 times/);
    expect(srv.hitsFor('/dl/t1/video__a.bin').length).toBe(3);
    expect(fs.existsSync(path.join(dir, 'video', 'a.bin'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'manifest.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.download', 'video__a.bin.partial'))).toBe(false);
    expect(discovered()).toBeNull();
  });

  it('joins a split file byte for byte', async () => {
    const big = rnd(250_000);
    const pack = buildPack('public', '1', { 'video/big.bin': big }, 100_000);
    expect(pack.manifest.files.find((f) => f.path === 'video/big.bin')?.parts.length).toBe(3);
    srv.releases = [{ tag: 't1', pack }];
    srv.cutOnce.add('video__big.bin.part2');
    srv.corruptOnce.add('video__big.bin.part3');
    await install(pack);
    expect(onDisk('video/big.bin').equals(big)).toBe(true);
    expect(fs.readdirSync(path.join(dir, 'video'))).toEqual(['big.bin']);
  });

  it('writes manifest.json last: an interrupted install is not discovered, and it resumes', async () => {
    const a = rnd(400_000);
    const pack = buildPack('public', '1', { 'video/a.bin': a, 'video/b.bin': rnd(10_000) });
    srv.releases = [{ tag: 't1', pack }];
    const ac = new AbortController();
    await expect(install(pack, { signal: ac.signal, onProgress: (p) => { if (p.doneBytes > 100_000) ac.abort(); } })).rejects.toMatchObject({ kind: 'aborted' });
    expect(fs.existsSync(path.join(dir, 'manifest.json'))).toBe(false);
    expect(discovered()).toBeNull();
    const partials = fs.readdirSync(path.join(dir, '.download'));
    expect(partials.length).toBeGreaterThan(0);
    await install(pack);
    expect(onDisk('video/a.bin').equals(a)).toBe(true);
    expect(discovered()).not.toBeNull();
  });

  it('a pack whose manifest.json is refused changes nothing in the pack folder', async () => {
    const bad = buildPack('public', '1', { 'video/a.bin': rnd(5_000) }, 1_900_000_000, Buffer.from(JSON.stringify({ version: 1, flavor: 'local', generated: 'x', items: [] })));
    srv.releases = [{ tag: 't1', pack: bad }];
    await expect(install(bad)).rejects.toThrow(/refused/);
    expect(fs.existsSync(path.join(dir, 'manifest.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'video', 'a.bin'))).toBe(false);
  });

  it('a public build refuses a local-media release without a single request', async () => {
    const loc = buildPack('local', '1', { 'video/a.bin': rnd(5_000) });
    srv.releases = [{ tag: 't1', pack: loc }];
    await expect(install(loc, {}, 't1', 'public')).rejects.toMatchObject({ kind: 'blocked' });
    expect(srv.hits.length).toBe(0);
  });

  it('update reuses unchanged files and removes the ones the new version dropped', async () => {
    const keep = rnd(20_000);
    const v1 = buildPack('public', '1', { 'video/keep.bin': keep, 'video/change.bin': rnd(20_000), 'video/gone.bin': rnd(20_000) });
    const v2 = buildPack('public', '2', { 'video/keep.bin': keep, 'video/change.bin': rnd(21_000), 'audio/new.bin': rnd(5_000) });
    srv.releases = [{ tag: 't1', pack: v1 }, { tag: 't2', pack: v2 }];
    await install(v1, {}, 't1');
    expect(fs.existsSync(path.join(dir, 'video', 'gone.bin'))).toBe(true);
    const before = srv.hits.length;
    const res = await install(v2, {}, 't2');
    expect(res.reusedFiles).toBe(1);
    expect(res.removed).toEqual(['video/gone.bin']);
    expect(srv.hits.slice(before).some((h) => h.url.includes('video__keep.bin'))).toBe(false);
    expect(srv.hits.slice(before).some((h) => h.url.includes('video__change.bin'))).toBe(true);
    expect(onDisk('video/change.bin').equals(v2.files.get('video/change.bin')!)).toBe(true);
    expect(onDisk('audio/new.bin').length).toBe(5_000);
    expect(fs.existsSync(path.join(dir, 'video', 'gone.bin'))).toBe(false);
    expect(readPackMeta(dir)?.version).toBe('2');
    expect((await verifyPack(dir)).ok).toBe(true);
  });

  it('an update that fails keeps nothing half done in the live files', async () => {
    const v1 = buildPack('public', '1', { 'video/a.bin': rnd(20_000) });
    const v2 = buildPack('public', '2', { 'video/a.bin': rnd(20_000) });
    srv.releases = [{ tag: 't1', pack: v1 }, { tag: 't2', pack: v2 }];
    await install(v1, {}, 't1');
    srv.alwaysCorrupt.add('video__a.bin');
    await expect(install(v2, {}, 't2')).rejects.toThrow(/checksum/);
    expect(onDisk('video/a.bin').equals(v1.files.get('video/a.bin')!)).toBe(true);
    expect(discovered()).not.toBeNull();
  });

  it('fails clearly when a download does not exist', async () => {
    const pack = buildPack('public', '1', { 'video/a.bin': rnd(5_000) });
    srv.releases = [{ tag: 't1', pack }];
    const rel = releaseOf(pack, srv, 'missing-tag');
    await expect(installPack({ http: testHttp(srv), release: rel, buildFlavor: 'public', targetDir: dir, delay: instant })).rejects.toThrow(/404/);
  });

  it('stops when there is not enough free space', async () => {
    const pack = buildPack('public', '1', { 'video/a.bin': rnd(5_000) });
    srv.releases = [{ tag: 't1', pack }];
    await expect(install(pack, { freeBytes: () => 10 })).rejects.toThrow(/Not enough free space/);
    expect(srv.hits.length).toBe(0);
  });
});

describe('verifyPack', () => {
  it('finds a tampered, a truncated and a missing file', async () => {
    const pack = buildPack('public', '1', { 'video/a.bin': rnd(20_000), 'video/b.bin': rnd(20_000), 'video/c.bin': rnd(20_000), 'video/d.bin': rnd(20_000) });
    srv.releases = [{ tag: 't1', pack }];
    await install(pack);
    expect(await verifyPack(dir)).toMatchObject({ ok: true, checked: 5, bad: [] });
    const a = path.join(dir, 'video', 'a.bin');
    const buf = fs.readFileSync(a);
    buf[100] ^= 1;
    fs.writeFileSync(a, buf);
    fs.truncateSync(path.join(dir, 'video', 'b.bin'), 100);
    fs.rmSync(path.join(dir, 'video', 'c.bin'));
    const r = await verifyPack(dir);
    expect(r.ok).toBe(false);
    expect(r.bad).toEqual(expect.arrayContaining([
      { path: 'video/a.bin', reason: 'hash' }, { path: 'video/b.bin', reason: 'size' }, { path: 'video/c.bin', reason: 'missing' },
    ]));
    expect(r.bad.length).toBe(3);
  });
  it('explains when there is no checksum list', async () => {
    const r = await verifyPack(dir);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/can't be verified/);
  });
});
