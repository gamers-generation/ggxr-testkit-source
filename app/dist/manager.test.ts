// SPDX-License-Identifier: GPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Flavor, PackStatus } from '../../core/types';
import { discoverPack } from '../media-pack';
import { realFs } from '../media-state';
import { planInstallRoot } from './location';
import { PackManager } from './manager';
import { FakeServer, buildPack, instant, rnd, testCfg, testHttp, tmpDir } from './test-util';

let srv: FakeServer;
let ud: string;
let enabled: boolean;
let reloads: number;
let events: PackStatus[];
beforeEach(async () => { srv = await new FakeServer().start(); ud = tmpDir(); enabled = false; reloads = 0; events = []; });
afterEach(async () => { await srv.stop(); fs.rmSync(ud, { recursive: true, force: true }); });

const root = (): string => path.join(ud, 'media', 'packs');
function manager(flavor: Flavor, cfgOver = {}): PackManager {
  return new PackManager({
    flavor, cfg: testCfg(srv, cfgOver), http: testHttp(srv), enabled: () => enabled, installRoot: root,
    active: (pack) => { const d = discoverPack({ flavor: pack, userDataDir: ud }, realFs).pack; return d ? { dir: d.dir, source: d.source, bytes: 1 } : null; },
    reload: () => { reloads++; }, emit: (s) => events.push(s), delay: instant,
  });
}
const pub = (v: string, size = 20_000) => buildPack('public', v, { 'video/a.bin': rnd(size) });

describe('PackManager', () => {
  it('makes no request of any kind while downloads are off', async () => {
    srv.releases = [{ tag: 't1', pack: pub('1') }];
    const m = manager('local');
    m.all();
    await m.check();
    expect(await m.install('public')).toMatchObject({ ok: false, error: expect.stringMatching(/Downloads are off/) });
    expect(await m.install('local')).toMatchObject({ ok: false });
    m.status('public');
    expect(srv.hits.length).toBe(0);
  });

  it('says downloads are not set up while there is no owner, with no request', async () => {
    enabled = true;
    const m = manager('public', { configured: false });
    expect(await m.install('public')).toMatchObject({ ok: false, error: 'This build has no download source set' });
    await m.check();
    expect(srv.hits.length).toBe(0);
  });

  it('checks, installs, reloads media and reports progress states', async () => {
    enabled = true;
    srv.releases = [{ tag: 't1', pack: pub('2026.12.01') }];
    const m = manager('public');
    expect(m.status('public')).toMatchObject({ state: 'none', installed: null });
    const checked = await m.check();
    expect(checked[0].available).toMatchObject({ version: '2026.12.01', tag: 't1' });
    const r = await m.install('public');
    expect(r).toMatchObject({ ok: true, pack: 'public' });
    expect(reloads).toBe(1);
    expect(m.status('public')).toMatchObject({ state: 'installed', installed: { version: '2026.12.01', source: 'download' } });
    expect(events.some((e) => e.state === 'downloading')).toBe(true);
    expect(events[events.length - 1].state).toBe('installed');
  });

  it('shows an update when a newer release exists, and updates', async () => {
    enabled = true;
    srv.releases = [{ tag: 't1', published: '2026-11-01T00:00:00Z', pack: pub('2026.11.01') }];
    const m = manager('public');
    await m.install('public');
    srv.releases.push({ tag: 't2', published: '2026-12-01T00:00:00Z', pack: pub('2026.12.01') });
    await m.check();
    expect(m.status('public').state).toBe('update');
    await m.install('public');
    expect(m.status('public')).toMatchObject({ state: 'installed', installed: { version: '2026.12.01' } });
  });

  it('a public build knows only the public pack and refuses the local one', async () => {
    enabled = true;
    srv.releases = [{ tag: 'p', pack: buildPack('local', '1', { 'video/a.bin': rnd(1000) }) }];
    const m = manager('public');
    expect(m.packs()).toEqual(['public']);
    expect(await m.install('local')).toMatchObject({ ok: false });
    expect(srv.hits.length).toBe(0);
    await m.check();
    expect(srv.hits.every((h) => !h.url.includes('/dl/p/video'))).toBe(true);
  });

  it('a local-media build lists local then public', () => {
    expect(manager('local').packs()).toEqual(['local', 'public']);
  });

  it('remove only deletes a pack the app installed', async () => {
    enabled = true;
    srv.releases = [{ tag: 't1', pack: pub('1') }];
    const m = manager('public');
    // A pack that is just sitting there (bundled, or the user's folder) has no marker: refused.
    const dir = path.join(root(), 'public');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{}');
    expect(m.remove('public')).toMatchObject({ ok: false, error: expect.stringMatching(/downloaded or copied/) });
    expect(fs.existsSync(path.join(dir, 'manifest.json'))).toBe(true);
    fs.rmSync(dir, { recursive: true });
    await m.install('public');
    expect(m.remove('public')).toMatchObject({ ok: true });
    expect(fs.existsSync(dir)).toBe(false);
    expect(m.status('public').state).toBe('none');
  });

  it('verify reports a tampered file', async () => {
    enabled = true;
    srv.releases = [{ tag: 't1', pack: pub('1') }];
    const m = manager('public');
    await m.install('public');
    const f = path.join(root(), 'public', 'video', 'a.bin');
    const b = fs.readFileSync(f);
    b[3] ^= 1;
    fs.writeFileSync(f, b);
    const v = await m.verify('public');
    expect(v.ok).toBe(false);
    expect(v.result?.bad).toEqual([{ path: 'video/a.bin', reason: 'hash' }]);
  });

  it('cancel stops a running install without an error and keeps the partial', async () => {
    enabled = true;
    srv.releases = [{ tag: 't1', pack: pub('1', 200_000) }];
    srv.stall.add('video__a.bin');
    const m = manager('public');
    const p = m.install('public');
    await new Promise((r) => setTimeout(r, 300));
    expect(m.status('public').state).toBe('downloading');
    m.cancel('public');
    expect(await p).toMatchObject({ ok: false, cancelled: true });
    expect(m.status('public')).toMatchObject({ state: 'none' });
    expect(m.status('public').error).toBeUndefined();
  });

  it('only one job runs at a time', async () => {
    enabled = true;
    srv.releases = [{ tag: 't1', pack: pub('1', 200_000) }];
    srv.stall.add('video__a.bin');
    const m = manager('public');
    const p = m.install('public');
    await new Promise((r) => setTimeout(r, 200));
    expect(await m.install('public')).toMatchObject({ ok: false, error: expect.stringMatching(/Wait for the other pack/) });
    m.cancel('public');
    await p;
  });

  it('copy from folder works with downloads off and a public build refuses a local-media folder', async () => {
    const src = path.join(ud, 'src');
    fs.mkdirSync(path.join(src, 'video'), { recursive: true });
    const p = buildPack('local', '1', { 'video/a.bin': rnd(3_000) });
    for (const [n, b] of p.files) fs.writeFileSync(path.join(src, n), b);
    const loc = manager('local');
    expect(await loc.copyFromFolder(src)).toMatchObject({ ok: true, pack: 'local' });
    expect(loc.status('local')).toMatchObject({ state: 'installed', installed: { source: 'folder' } });
    expect(srv.hits.length).toBe(0);
    fs.rmSync(path.join(ud, 'media'), { recursive: true });
    const pubm = manager('public');
    expect(await pubm.copyFromFolder(src)).toMatchObject({ ok: false });
    expect(fs.existsSync(path.join(root(), 'local'))).toBe(false);
  });
});

describe('planInstallRoot', () => {
  it('uses the exe folder when it is writable, else userData', () => {
    const exe = path.join(ud, 'app');
    fs.mkdirSync(exe);
    expect(planInstallRoot({ exeDir: exe, userData: path.join(ud, 'u'), packaged: true })).toEqual({ root: path.join(exe, 'media', 'packs'), kind: 'exe' });
    const ro = { mkdirSync: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); }, writeFileSync: () => undefined, rmSync: () => undefined };
    expect(planInstallRoot({ exeDir: exe, userData: path.join(ud, 'u'), packaged: true }, ro)).toEqual({ root: path.join(ud, 'u', 'media', 'packs'), kind: 'userData' });
  });
  it('portable builds (zip, Lite exe) install into data\\media next to the exe, which userData already is', () => {
    const data = path.join(ud, 'app', 'data');
    expect(planInstallRoot({ exeDir: path.join(ud, 'app'), userData: data, packaged: true, portableData: true })).toEqual({ root: path.join(data, 'media', 'packs'), kind: 'data' });
  });
  it('an unpackaged run (dev) always uses userData', () => {
    expect(planInstallRoot({ exeDir: 'C:/electron', userData: path.join(ud, 'u'), packaged: false }).kind).toBe('userData');
  });
});
