// SPDX-License-Identifier: GPL-3.0-only
// CI-style check: the public tree (everything outside private/) must have no private marker, local path, key or token.
// In the private repo this scans the files that `node scripts/public-tree.mjs export` would copy; in the public repo, every file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { buildHashes, findPrivateMarker, words } from './private-markers.mjs';
// @ts-expect-error plain ESM script without types
import { formatFindings, listPublicFiles, ROOT, scanFiles, scanText } from './public-tree.mjs';
// @ts-expect-error plain ESM script without types
import { phraseHash, tokenHash } from '../media/tools/blocked-media.mjs';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const { resolveFlavor, PUBLIC } = require('./flavor.cjs');

describe('public tree', () => {
  it('has no private marker, local path, key or token in any public file', () => {
    const files: string[] = listPublicFiles();
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.startsWith('private/'))).toBe(false);
    const findings = scanFiles(ROOT, files);
    expect(formatFindings(findings)).toBe('');
  }, 60_000);
});

describe('blocked media in an exported public tree', () => {
  // synthetic list: id "blk-track", title "Blocked Track Title", bytes "BLOCKED-BYTES"
  const lists = { ids: [tokenHash('blk-track')], phrases: [phraseHash('Blocked Track Title')], files: [crypto.createHash('sha256').update('BLOCKED-BYTES').digest('hex')] };
  const mk = (files: Record<string, string>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-blk-tree-'));
    for (const [rel, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), c); }
    return dir;
  };
  const rules = (files: Record<string, string>) => {
    const dir = mk(files);
    try { return scanFiles(dir, Object.keys(files).sort(), lists).map((f: { rule: string }) => f.rule); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  it('passes a clean tree', () => { expect(rules({ 'media/apk/music/other.opus': 'fine', 'README.md': 'hello' })).toEqual([]); });
  it('fails on the file name', () => { expect(rules({ 'media/apk/music/blk-track.opus': 'fine' })).toContain('blocked-media-name'); });
  it('fails on the bytes, whatever the name (binary and text)', () => {
    expect(rules({ 'media/apk/music/renamed.opus': 'BLOCKED-BYTES' })).toContain('blocked-media-hash');
    expect(rules({ 'docs/x.txt': 'BLOCKED-BYTES' })).toContain('blocked-media-hash');
  });
  it('fails on the id or the title in a text file', () => {
    expect(rules({ 'media/apk/manifest.json': '{"id": "blk-track"}' })).toContain('blocked-media-text');
    expect(rules({ 'docs/credits.md': 'Blocked Track Title (Extended) by someone' })).toContain('blocked-media-text');
  });
});

describe('scan rules', () => {
  const hit = (text: string) => scanText('x.txt', text).map((f: { rule: string }) => f.rule);
  // The samples are joined at run time so this file does not trip its own scan.
  const j = (...p: string[]) => p.join('');
  it('flags local paths, state files, sourcePath, mail and keys', () => {
    expect(hit(j('root: "D:', '/GG/stuff"'))).toContain('local-gg-path');
    expect(hit(j('C:', '\\Users\\alex\\AppData'))).toContain('user-profile-path');
    expect(hit('C:/Users/you/Documents/GGXR Reports')).toEqual([]);
    expect(hit(j('.build-state/', 'private', '.json'))).toContain('private-state-file');
    expect(hit(j('{ "source', 'Path": "x" }'))).toContain('source-path-field');
    expect(hit(j('mail someone@', 'gmail.com'))).toContain('gmail-address');
    expect(hit(`token gh${'o'}_${'a'.repeat(36)}`)).toContain('github-token');
    expect(hit(`-----BEGIN RSA ${'PRIVATE'} KEY-----`)).toContain('private-key');
  });
  it('leaves ordinary code alone', () => {
    expect(hit('const minA = Math.min(minA, t); // luminance, dominant axis, run it twice')).toEqual([]);
    expect(hit('packs/private is refused by a public build')).toEqual([]);
  });
});

describe('private markers', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-markers-'));
  const file = path.join(tmp, 'm.json');
  fs.writeFileSync(file, JSON.stringify(buildHashes('ci bandname\ncs Rook\ncs Old Song')));
  it('matches whole words, in names any case, in text cs markers need exact case', () => {
    expect(findPrivateMarker('mv-bandname-01.mp4', 'name', file)).toBe('bandname');
    expect(findPrivateMarker('BANDNAME live', 'text', file)).toBe('BANDNAME');
    expect(findPrivateMarker('bandnames', 'text', file)).toBeNull();
    expect(findPrivateMarker('the rook moves', 'text', file)).toBeNull();
    expect(findPrivateMarker('Rook line', 'text', file)).toBe('Rook');
    expect(findPrivateMarker('clip-old-song.json', 'name', file)).toBe('old song');
  });
  it('rejects bad lines and splits words on punctuation', () => {
    expect(() => buildHashes('xx foo')).toThrow();
    expect(() => buildHashes('ci a b c d')).toThrow();
    expect(words("Rook's Old-Song A+B")).toEqual(['Rook', 's', 'Old', 'Song', 'A', 'B']);
  });
  it('the shipped hash file has hashes only', () => {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'private-markers.json'), 'utf8'));
    for (const k of ['ci', 'csText', 'csName']) for (const h of j[k]) expect(h).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('flavour', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-flavor-'));
  const none = path.join(tmp, 'missing.json');
  const ov = path.join(tmp, 'flavor.json');
  fs.writeFileSync(ov, JSON.stringify({ appId: 'a.b.c', productName: 'Kit (p)', packs: ['private', 'public'] })); // the overlay still says 'private'; it is read as 'local'
  it('defaults to public without the overlay and refuses local', () => {
    expect(resolveFlavor('', none)).toBe(PUBLIC);
    expect(resolveFlavor(undefined, none).productName).toBe('GGXR Test Kit');
    expect(() => resolveFlavor('local', none)).toThrow(/local overlay/);
    expect(() => resolveFlavor('private', none)).toThrow(/local overlay/); // old alias
    expect(() => resolveFlavor('other', none)).toThrow(/invalid flavour/);
  });
  it('defaults to local with the overlay, and public stays public', () => {
    expect(resolveFlavor('', ov)).toMatchObject({ flavor: 'local', appId: 'a.b.c', productName: 'Kit (p)', updates: false, packs: ['local', 'public'] });
    expect(resolveFlavor('local', ov).flavor).toBe('local');
    expect(resolveFlavor('private', ov).flavor).toBe('local'); // old alias
    expect(resolveFlavor('public', ov)).toBe(PUBLIC);
    expect(PUBLIC).toMatchObject({ updates: true, packs: ['public'] });
  });
});
