// SPDX-License-Identifier: GPL-3.0-only
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { candidatePackDirs, discoverPack, isSafeRelPath, looksLikeLocalPackPath, validateManifest, type FsLike } from './media-pack';

const variant = { file: 'video/a.mp4', codec: 'h264', mime: 'video/mp4', hdr: false, bytes: 10 };
const item = (over: Record<string, unknown> = {}) => ({ id: 'a', title: 'A', kind: 'video', purpose: 'x', tags: ['t'], loop: true, variants: [variant], licenseId: 'CC0', ...over });
const manifest = (flavor: string, items: unknown[]) => ({ version: 1, flavor, generated: '2026-11-17T00:00:00Z', items });

describe('candidatePackDirs', () => {
  const env = { portableDir: 'C:/portable', installDir: 'C:/install', resourcesPath: 'C:/res', repoRoot: 'C:/repo' };
  it('searches portable/install, resources, dev repo in order', () => {
    const dirs = candidatePackDirs({ ...env, flavor: 'local' }).map((c) => c.source);
    expect([...new Set(dirs)]).toEqual(['portable', 'resources', 'dev']);
    expect(candidatePackDirs({ ...env, flavor: 'local' })[0].dir).toBe(path.normalize('C:/portable/media/packs/local'));
  });
  it('a public build never builds a local pack path', () => {
    const c = candidatePackDirs({ ...env, flavor: 'public', userDir: 'D:/x/packs/local' });
    expect(c.length).toBeGreaterThan(0);
    for (const x of c) expect(looksLikeLocalPackPath(x.dir)).toBe(false);
    expect(c.every((x) => !/[\\/]packs[\\/](local|private)/i.test(x.dir))).toBe(true);
  });
  it('a user folder is tried first (as the pack itself or containing media/packs/<flavor>)', () => {
    const c = candidatePackDirs({ ...env, flavor: 'public', userDir: 'E:/mypack' });
    expect(c[0]).toEqual({ dir: path.normalize('E:/mypack'), source: 'user' });
    expect(c[1].dir).toBe(path.normalize('E:/mypack/media/packs/public'));
  });
});

describe('candidatePackDirs: downloaded packs', () => {
  const env = { portableDir: 'C:/portable', installDir: 'C:/install', userDataDir: 'C:/ud', resourcesPath: 'C:/res', repoRoot: 'C:/repo' };
  it('adds <userData>/media/packs/<flavor> right after the install dir', () => {
    const c = candidatePackDirs({ ...env, flavor: 'public' });
    expect(c.map((x) => x.source)).toEqual(['portable', 'portable', 'downloaded', 'resources', 'dev']);
    expect(c[2].dir).toBe(path.normalize('C:/ud/media/packs/public'));
  });
  it('a public build never builds the local downloaded path', () => {
    expect(candidatePackDirs({ ...env, flavor: 'public' }).every((x) => !/[\\/]packs[\\/](local|private)/i.test(x.dir))).toBe(true);
    expect(candidatePackDirs({ ...env, flavor: 'local', userDataDir: 'C:/ud' }).map((c) => c.dir)).toContain(path.normalize('C:/ud/media/packs/local'));
  });
  it('discovers a pack that was downloaded into userData', () => {
    const files: Record<string, string> = { [path.normalize('C:/ud/media/packs/public/manifest.json')]: JSON.stringify(manifest('public', [item()])) };
    const fs: FsLike = { readText: (f) => files[path.normalize(f)] ?? null, exists: () => true };
    const r = discoverPack({ ...env, flavor: 'public' }, fs);
    expect(r.pack?.source).toBe('downloaded');
  });
});

describe('validateManifest', () => {
  it('accepts a good manifest and skips bad items with warnings', () => {
    const r = validateManifest(manifest('public', [item(), item({ id: 'b', kind: 'gif' }), item({ id: 'c', variants: [] }), item({ id: 'a' }), 5, item({ id: 'd', variants: [{ ...variant, file: '../x.mp4' }] })]), 'public');
    if ('error' in r) throw new Error(r.error);
    expect(r.manifest.items.map((i) => i.id)).toEqual(['a']);
    expect(r.warnings.length).toBe(6);
  });
  it('drops variants whose file is missing and skips items left with none', () => {
    const r = validateManifest(manifest('public', [item({ variants: [variant, { ...variant, file: 'video/b.mp4' }] }), item({ id: 'z', variants: [{ ...variant, file: 'video/none.mp4' }] })]), 'public', (rel) => rel !== 'video/none.mp4' && rel !== 'video/b.mp4');
    if ('error' in r) throw new Error(r.error);
    expect(r.manifest.items.map((i) => i.id)).toEqual(['a']);
    expect(r.manifest.items[0].variants.length).toBe(1);
  });
  it('a public build refuses a local manifest', () => {
    const r = validateManifest(manifest('local', [item({ licenseId: 'local' })]), 'public');
    expect(r).toEqual({ error: 'a public build refuses a local-media pack' });
  });
  it('a local-media build accepts both flavours', () => {
    expect('error' in validateManifest(manifest('local', [item({ licenseId: 'local' })]), 'local')).toBe(false);
    expect('error' in validateManifest(manifest('public', [item()]), 'local')).toBe(false);
  });
  it('an item with an unknown licence is skipped in a public build and kept (as unknown) in a local-media build', () => {
    const pub = validateManifest(manifest('public', [item({ id: 'trk', licenseId: 'unknown' }), item({ id: 'ok' })]), 'public');
    if ('error' in pub) throw new Error(pub.error);
    expect(pub.manifest.items.map((i) => i.id)).toEqual(['ok']);
    expect(pub.warnings.join(' ')).toContain('unknown licence');
    const loc = validateManifest(manifest('local', [item({ id: 'trk', licenseId: 'Unknown' }), item({ id: 'ok' })]), 'local');
    if ('error' in loc) throw new Error(loc.error);
    expect(loc.manifest.items.map((i) => `${i.id}:${i.licenseId}`)).toEqual(['trk:unknown', 'ok:CC0']);
  });
  it('a public build skips items marked private even in a public manifest', () => {
    const r = validateManifest(manifest('public', [item({ licenseId: 'local' }), item({ id: 'ok' })]), 'public');
    if ('error' in r) throw new Error(r.error);
    expect(r.manifest.items.map((i) => i.id)).toEqual(['ok']);
  });
  it('rejects malformed manifests as a whole', () => {
    expect('error' in validateManifest(null, 'public')).toBe(true);
    expect('error' in validateManifest({ version: 2, flavor: 'public', items: [] }, 'public')).toBe(true);
    expect('error' in validateManifest({ version: 1, flavor: 'x', items: [] }, 'public')).toBe(true);
    expect('error' in validateManifest({ version: 1, flavor: 'public' }, 'public')).toBe(true);
  });
});

describe('isSafeRelPath', () => {
  it('allows plain relative paths only', () => {
    expect(isSafeRelPath('a/b.mp4')).toBe(true);
    for (const bad of ['../a', 'a/../b', '/a', 'C:\\a', 'a//b', '', 'a\0b']) expect(isSafeRelPath(bad)).toBe(false);
  });
});

describe('discoverPack', () => {
  const files = new Map<string, string>();
  const fs: FsLike = { readText: (f) => files.get(path.normalize(f)) ?? null, exists: () => true };
  const put = (dir: string, m: unknown) => files.set(path.normalize(path.join(dir, 'manifest.json')), typeof m === 'string' ? m : JSON.stringify(m));
  const env = { repoRoot: 'C:/repo', resourcesPath: 'C:/res' };

  it('a missing pack is fine', () => {
    files.clear();
    const r = discoverPack({ ...env, flavor: 'public' }, fs);
    expect(r.pack).toBeNull();
    expect(r.searched.length).toBe(2);
  });
  it('first valid candidate wins; invalid JSON is reported and skipped', () => {
    files.clear();
    put('C:/res/media/packs/public', '{oops');
    put('C:/repo/media/packs/public', manifest('public', [item()]));
    const r = discoverPack({ ...env, flavor: 'public' }, fs);
    expect(r.pack?.source).toBe('dev');
    expect(r.problems.length).toBe(1);
  });
  it('public build: a local manifest is refused and never used, even from the user folder', () => {
    files.clear();
    put('E:/chosen', manifest('local', [item({ licenseId: 'local' })]));
    const r = discoverPack({ ...env, flavor: 'public', userDir: 'E:/chosen' }, fs);
    expect(r.pack).toBeNull();
    expect(r.problems[0]).toContain('refuses a local-media pack');
  });
  it('public build never even looks at a local pack path', () => {
    files.clear();
    put('C:/repo/media/packs/local', manifest('local', []));
    const r = discoverPack({ ...env, flavor: 'public' }, fs);
    expect(r.pack).toBeNull();
    expect(r.searched.every((s) => !/[\\/]packs[\\/](local|private)/i.test(s))).toBe(true);
  });
});

describe('legacy private spelling', () => {
  const env = { portableDir: 'C:/portable', repoRoot: 'C:/repo' };
  it('a local-media build also searches the old packs/private folder, after packs/local', () => {
    const d = candidatePackDirs({ ...env, flavor: 'local' }).map((c) => c.dir);
    expect(d.indexOf(path.normalize('C:/portable/media/packs/local'))).toBeLessThan(d.indexOf(path.normalize('C:/portable/media/packs/private')));
    expect(d).toContain(path.normalize('C:/portable/media/packs/private'));
  });
  it('a manifest that says private (flavor and licenseId) loads as local', () => {
    const r = validateManifest(manifest('private', [item({ licenseId: 'private' })]), 'local');
    if ('error' in r) throw new Error(r.error);
    expect(r.manifest.flavor).toBe('local');
    expect(r.manifest.items[0].licenseId).toBe('local');
  });
  it('a public build still refuses it', () => {
    expect(validateManifest(manifest('private', [item({ licenseId: 'private' })]), 'public')).toEqual({ error: 'a public build refuses a local-media pack' });
    expect(looksLikeLocalPackPath('D:/x/packs/private')).toBe(true);
  });
});
