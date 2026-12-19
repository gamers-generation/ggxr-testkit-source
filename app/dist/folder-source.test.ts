// SPDX-License-Identifier: GPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Flavor } from '../../core/types';
import { discoverPack } from '../media-pack';
import { realFs } from '../media-state';
import { PACK_META, readPackMeta } from './finalize';
import { copyPackFromFolder } from './folder-source';
import { verifyPack } from './verify';
import { packTargetDir } from './util';
import { buildPack, rnd, tmpDir, type BuiltPack } from './test-util';

let root: string;
let src: string;
let packs: string;
beforeEach(() => { root = tmpDir(); src = path.join(root, 'src'); packs = path.join(root, 'media', 'packs'); fs.mkdirSync(src, { recursive: true }); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const write = (dir: string, rel: string, data: Buffer): void => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), data); };
const flat = (dir: string, p: BuiltPack): void => { for (const [n, b] of p.assets) write(dir, n, b); write(dir, 'pack-manifest.json', Buffer.from(JSON.stringify(p.manifest))); };
const tree = (dir: string, p: BuiltPack, withList: boolean): void => { for (const [n, b] of p.files) write(dir, n, b); if (withList) write(dir, 'pack-manifest.json', Buffer.from(JSON.stringify(p.manifest))); };
const copy = (flavor: Flavor, from = src) => copyPackFromFolder({ srcDir: from, installRoot: packs, buildFlavor: flavor });
const found = (f: Flavor) => discoverPack({ flavor: f, userDir: path.join(root, 'media', 'packs', f) }, realFs).pack;

describe('copyPackFromFolder', () => {
  it('copies a pack-release output folder (flat assets, split parts) and checks everything', async () => {
    const big = rnd(150_000);
    const p = buildPack('local', '2026.12.01', { 'video/big.bin': big, 'video/s.bin': rnd(4_000) }, 60_000);
    flat(src, p);
    const r = await copy('local');
    expect(r).toMatchObject({ pack: 'local', version: '2026.12.01', files: 3 });
    expect(fs.readFileSync(path.join(packs, 'local', 'video', 'big.bin')).equals(big)).toBe(true);
    expect(readPackMeta(path.join(packs, 'local'))).toMatchObject({ source: 'folder', pack: 'local' });
    expect(found('local')).not.toBeNull();
    expect((await verifyPack(path.join(packs, 'local'))).ok).toBe(true);
    expect(fs.existsSync(path.join(packs, 'local', '.download'))).toBe(false);
  });

  it('copies a pack folder with a pack-manifest.json (real paths)', async () => {
    const p = buildPack('local', '3', { 'video/a.bin': rnd(8_000) });
    tree(src, p, true);
    expect((await copy('local')).files).toBe(2);
    expect(found('local')).not.toBeNull();
  });

  it('copies a plain pack folder by hashing the source and the copy, and can then be verified', async () => {
    const p = buildPack('local', '3', { 'video/a.bin': rnd(8_000), 'LICENSES.json': Buffer.from('{}') });
    tree(src, p, false);
    const r = await copy('local');
    expect(r.version).toBe('2026-12-01');
    expect(r.files).toBe(3);
    const v = await verifyPack(path.join(packs, 'local'));
    expect(v).toMatchObject({ ok: true, checked: 3 });
  });

  it('finds the pack under media/packs/<flavor> inside the chosen folder', async () => {
    const p = buildPack('local', '3', { 'video/a.bin': rnd(2_000) });
    tree(path.join(src, 'media', 'packs', 'local'), p, false);
    expect((await copy('local')).pack).toBe('local');
  });

  it('refuses a file that does not match its checksum and installs nothing', async () => {
    const p = buildPack('local', '3', { 'video/a.bin': rnd(8_000), 'video/b.bin': rnd(8_000) });
    flat(src, p);
    const f = path.join(src, 'video__b.bin');
    const b = fs.readFileSync(f);
    b[50] ^= 1;
    fs.writeFileSync(f, b);
    await expect(copy('local')).rejects.toThrow(/video\/b\.bin.*does not match its checksum.*Nothing was installed/);
    expect(fs.existsSync(path.join(packs, 'local', 'manifest.json'))).toBe(false);
    expect(fs.existsSync(path.join(packs, 'local', 'video'))).toBe(false);
    expect(found('local')).toBeNull();
    expect(fs.existsSync(path.join(packs, 'local', '.download'))).toBe(false);
  });

  it('refuses a mismatched file in a folder that has real paths and a pack-manifest.json', async () => {
    const p = buildPack('local', '3', { 'video/a.bin': rnd(8_000) });
    tree(src, p, true);
    fs.appendFileSync(path.join(src, 'video', 'a.bin'), 'x');
    await expect(copy('local')).rejects.toThrow(/does not match its checksum/);
    expect(found('local')).toBeNull();
  });

  it('a public build refuses anything that is not a public pack', async () => {
    const loc = buildPack('local', '1', { 'video/a.bin': rnd(2_000) });
    flat(src, loc);
    await expect(copy('public')).rejects.toMatchObject({ kind: 'blocked' });
    fs.rmSync(src, { recursive: true });
    tree(src, loc, false);
    await expect(copy('public')).rejects.toMatchObject({ kind: 'blocked' });
    const named = path.join(root, 'packs', 'local');
    tree(named, loc, false);
    await expect(copy('public', named)).rejects.toThrow(/public pack/);
    expect(fs.existsSync(path.join(packs, 'local'))).toBe(false);
  });

  it('a public build copies a public pack', async () => {
    const pub = buildPack('public', '1', { 'video/a.bin': rnd(2_000) });
    flat(src, pub);
    expect((await copy('public')).pack).toBe('public');
  });

  it('refuses a folder that is not a pack, and the installed pack itself', async () => {
    write(src, 'readme.txt', Buffer.from('hi'));
    await expect(copy('local')).rejects.toThrow(/No pack found/);
    const p = buildPack('local', '1', { 'video/a.bin': rnd(2_000) });
    flat(src, p);
    await copy('local');
    await expect(copy('local', path.join(packs, 'local'))).rejects.toThrow(/already installed/);
  });
});

describe('legacy private spelling', () => {
  it("copies a folder whose pack-manifest.json says 'private' and installs it as local", async () => {
    const p = buildPack('local', '5', { 'video/a.bin': rnd(8_000) });
    tree(src, p, false);
    write(src, 'pack-manifest.json', Buffer.from(JSON.stringify({ ...p.manifest, pack: 'private' })));
    expect(await copy('local')).toMatchObject({ pack: 'local', version: '5' });
    expect(fs.existsSync(path.join(packs, 'local', 'manifest.json'))).toBe(true);
  });
  it("finds a pack in a source folder's old packs/private folder", async () => {
    const p = buildPack('local', '6', { 'video/a.bin': rnd(8_000) });
    tree(path.join(src, 'media', 'packs', 'private'), p, true);
    expect((await copy('local')).pack).toBe('local');
  });
  it("keeps using an existing installed 'private' folder when there is no 'local' one", async () => {
    const old = buildPack('local', '7', { 'video/a.bin': rnd(8_000) });
    tree(path.join(packs, 'private'), old, true);
    expect(packTargetDir(packs, 'local')).toBe(path.join(packs, 'private'));
    expect(packTargetDir(packs, 'public')).toBe(path.join(packs, 'public'));
    fs.mkdirSync(path.join(packs, 'local'));
    expect(packTargetDir(packs, 'local')).toBe(path.join(packs, 'local'));
  });
  it("readPackMeta reads a pack.json that says 'private' as local", async () => {
    const p = buildPack('local', '8', { 'video/a.bin': rnd(8_000) });
    tree(src, p, true);
    await copy('local');
    const f = path.join(packs, 'local', PACK_META);
    const before = fs.readFileSync(f, 'utf8');
    const after = before.replace(/"pack":\s*"local"/, '"pack": "private"');
    expect(after).not.toBe(before);
    fs.writeFileSync(f, after);
    expect(readPackMeta(path.join(packs, 'local'))).toMatchObject({ pack: 'local' });
  });
});
