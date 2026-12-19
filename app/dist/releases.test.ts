// SPDX-License-Identifier: GPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PACK_MANIFEST_ASSET } from '../../core/types';
import { findPackRelease, parsePackManifest } from './releases';
import { FakeServer, buildPack, rnd, testCfg, testHttp } from './test-util';

let srv: FakeServer;
beforeEach(async () => { srv = await new FakeServer().start(); });
afterEach(async () => { await srv.stop(); });

const small = (pack: 'public' | 'local', version: string) => buildPack(pack, version, { 'video/a.bin': rnd(2000) });

describe('parsePackManifest', () => {
  const good = () => JSON.parse(JSON.stringify(small('public', '1').manifest)) as Record<string, any>;
  it('accepts a good manifest', () => {
    const m = parsePackManifest(good(), 'public', 'local');
    expect(m.files.map((f) => f.path).sort()).toEqual(['manifest.json', 'video/a.bin']);
  });
  it('rejects bad shapes with a plain message', () => {
    const cases: Array<[string, (m: Record<string, any>) => void]> = [
      ['schema', (m) => { m.schema = 2; }],
      ['unsafe path', (m) => { m.files[0].path = '../evil.bin'; }],
      ['absolute path', (m) => { m.files[0].path = 'C:/evil.bin'; }],
      ['download dir', (m) => { m.files[0].path = '.download/x'; }],
      ['reserved name', (m) => { m.files[0].path = '.ggxr-pack.json'; }],
      ['bad sha', (m) => { m.files[0].sha256 = 'XYZ'; m.files[0].parts[0].sha256 = 'XYZ'; }],
      ['size sum', (m) => { m.files[0].size += 1; }],
      ['asset name', (m) => { m.files[0].parts[0].asset = '../x'; }],
      ['no manifest.json', (m) => { m.files = m.files.filter((f: any) => f.path !== 'manifest.json'); }],
      ['wrong pack', (m) => { m.pack = 'local'; }],
      ['duplicate path', (m) => { m.files[1].path = m.files[0].path.toUpperCase(); }],
    ];
    for (const [label, mutate] of cases) {
      const m = good();
      mutate(m);
      expect(() => parsePackManifest(m, 'public', 'local'), label).toThrow();
    }
  });
  it('requires every part to be an asset of the release, with the same size', () => {
    const m = good();
    const assets = new Map([[m.files[0].parts[0].asset as string, { name: 'x', url: 'u', size: m.files[0].parts[0].size as number }]]);
    expect(() => parsePackManifest(m, 'public', 'local', assets)).toThrow(/missing from the release/);
    for (const f of m.files) for (const p of f.parts) assets.set(p.asset, { name: p.asset, url: 'u', size: p.size + 1 });
    expect(() => parsePackManifest(m, 'public', 'local', assets)).toThrow(/different size/);
  });
  it("reads an older pack list that says 'private' as the local pack", () => {
    const m = JSON.parse(JSON.stringify(small('local', '1').manifest));
    m.pack = 'private';
    expect(parsePackManifest(m, 'local', 'local').pack).toBe('local');
    expect(() => parsePackManifest(m, 'local', 'public')).toThrow(/public build does not accept a local-media pack/);
  });
  it('a public build refuses a local manifest', () => {
    const m = JSON.parse(JSON.stringify(small('local', '1').manifest));
    expect(() => parsePackManifest(m, 'local', 'public')).toThrow(/public build does not accept a local-media pack/);
  });
});

describe('findPackRelease', () => {
  it('returns the newest release of the wanted pack', async () => {
    srv.releases = [
      { tag: 'pack-public-1', published: '2026-11-01T00:00:00Z', pack: small('public', '1') },
      { tag: 'pack-public-2', published: '2026-12-01T00:00:00Z', pack: small('public', '2') },
      { tag: 'pack-private-9', published: '2026-12-02T00:00:00Z', pack: small('local', '9') },
    ];
    const r = await findPackRelease(testHttp(srv), testCfg(srv), 'public', 'local');
    expect(r?.version).toBe('2');
    const p = await findPackRelease(testHttp(srv), testCfg(srv), 'local', 'local');
    expect(p?.version).toBe('9');
    expect(r?.urls.size).toBe(2);
  });
  it('skips drafts and releases without a pack-manifest asset', async () => {
    srv.releases = [{ tag: 'v1', draft: true, pack: small('public', '5') }, { tag: 'v0', pack: small('public', '4') }];
    expect((await findPackRelease(testHttp(srv), testCfg(srv), 'public', 'public'))?.version).toBe('4');
    expect(PACK_MANIFEST_ASSET).toBe('pack-manifest.json');
  });
  it('says nothing is published when there are no releases', async () => {
    expect(await findPackRelease(testHttp(srv), testCfg(srv), 'public', 'public')).toBeNull();
  });
  it('a public build never asks for the local pack', async () => {
    srv.releases = [{ tag: 'pack-private-9', pack: small('local', '9') }];
    await expect(findPackRelease(testHttp(srv), testCfg(srv), 'local', 'public')).rejects.toMatchObject({ kind: 'blocked' });
    expect(srv.hits.length).toBe(0);
  });
  it('a public build does not even open a release tagged private or local', async () => {
    srv.releases = [{ tag: 'pack-private-9', pack: small('local', '9') }];
    expect(await findPackRelease(testHttp(srv), testCfg(srv), 'public', 'public')).toBeNull();
    expect(srv.hits.filter((h) => h.url.includes('/dl/')).length).toBe(0);
  });
  it('a public build refuses a manifest that says local, and downloads none of its files', async () => {
    const loc = small('local', '9');
    srv.releases = [{ tag: 'v9', pack: loc }];
    await expect(findPackRelease(testHttp(srv), testCfg(srv), 'public', 'public')).rejects.toThrow(/No public pack found\. 1 release had a manifest for a different pack/);
    const assetHits = srv.hits.filter((h) => h.url.includes('/dl/') && !h.url.endsWith('pack-manifest.json'));
    expect(assetHits.length).toBe(0);
  });
  it('a public release that is edited to say local is refused too', async () => {
    const pub = small('public', '1');
    srv.releases = [{ tag: 'v1', pack: pub, manifestOverride: { ...pub.manifest, pack: 'local' } }];
    await expect(findPackRelease(testHttp(srv), testCfg(srv), 'public', 'public')).rejects.toThrow(/different pack/);
    expect(srv.hits.filter((h) => h.url.includes('/dl/') && !h.url.endsWith('pack-manifest.json')).length).toBe(0);
  });
  it('is not set up without an owner', async () => {
    await expect(findPackRelease(testHttp(srv), testCfg(srv, { configured: false }), 'public', 'public')).rejects.toThrow(/no download source/);
    expect(srv.hits.length).toBe(0);
  });
});
