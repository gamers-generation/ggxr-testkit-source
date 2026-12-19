// SPDX-License-Identifier: GPL-3.0-only
// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tokenHash } from './blocked-media.mjs';
import { buildRelease, assetNameFor, baseAssetName, planParts, isSafeRelPath, walkPack } from './pack-release.mjs';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pack-release.mjs');
const tmps = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-pr-')); tmps.push(d); return d; };
afterEach(() => { while (tmps.length) fs.rmSync(tmps.pop(), { recursive: true, force: true }); });
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const markerFn = (t) => (/secret-clip/i.test(t) ? 'secret-clip' : null); // stand-in for the hashed marker list
const okAudit = () => ({ ok: true, errors: [], checked: 3 });

function makePack(extra = {}) {
  const root = tmp();
  const src = path.join(root, 'packs', 'public');
  const files = {
    'manifest.json': '{"x":1}',
    'LICENSES.json': '{}',
    'video/a b.mp4': crypto.randomBytes(3500),
    'audio/tone.wav': crypto.randomBytes(500),
    'audio/tone_wav': Buffer.from('collides?'),
    'video/a_b.mp4': Buffer.from('also collides'),
    'Thumbs.db': 'junk', 'video/.DS_Store': 'junk', 'video/x.mp4.partial': 'junk',
    ...extra,
  };
  for (const [rel, data] of Object.entries(files)) {
    const f = path.join(src, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data);
  }
  return { root, src, out: path.join(root, 'out') };
}

describe('helpers', () => {
  it('asset names are flat and safe, collisions get suffixes', () => {
    expect(baseAssetName('video/a b.mp4')).toBe('video__a_b.mp4');
    const used = new Set();
    expect(assetNameFor('video/a b.mp4', used)).toBe('video__a_b.mp4');
    expect(assetNameFor('video/a_b.mp4', used)).toBe('video__a_b.mp4-2');
    expect(assetNameFor('video/a?b.mp4', used)).toBe('video__a_b.mp4-3');
  });
  it('planParts splits by byte range', () => {
    expect(planParts(10, 10)).toEqual([{ index: 0, offset: 0, length: 10 }]);
    expect(planParts(25, 10).map((p) => p.length)).toEqual([10, 10, 5]);
    expect(planParts(0, 10)).toHaveLength(1);
  });
  it('isSafeRelPath rules', () => {
    for (const bad of ['', '/a', '\\a', 'C:/a', 'a/../b', 'a//b', '../a', 'a/']) expect(isSafeRelPath(bad)).toBe(false);
    expect(isSafeRelPath('video/a.mp4')).toBe(true);
  });
});

describe('buildRelease: blocked media', () => {
  const lists = { ids: [tokenHash('blk-track')], phrases: [], files: [sha('BLOCKED-BYTES')] };
  const build = (extra, partMax = 1000) => {
    const { src, out } = makePack(extra);
    return () => buildRelease({ pack: 'public', version: '1', src, out, partMax, auditFn: okAudit, auditRoot: path.dirname(path.dirname(src)), blocked: lists });
  };
  it('refuses a file that is named after a blocked item, and removes the release folder it wrote', () => {
    const { src, out } = makePack({ 'music/blk-track.opus': 'fine' });
    expect(() => buildRelease({ pack: 'public', version: '1', src, out, auditFn: okAudit, auditRoot: path.dirname(path.dirname(src)), blocked: lists })).toThrow(/blocked media/);
    expect(fs.existsSync(path.join(out, 'public-1'))).toBe(false);
  });
  it('refuses a renamed file whose bytes are blocked (also when the pack is split into parts)', () => {
    expect(build({ 'music/renamed.opus': 'BLOCKED-BYTES' }, 1_000_000)).toThrow(/blocked media/);
    expect(build({ 'music/renamed.opus': 'BLOCKED-BYTES' }, 5)).toThrow(/whole-file sha256 .* is blocked media/);
  });
  it('builds a clean pack', () => { expect(build({ 'music/other.opus': 'fine' })().files).toBeGreaterThan(3); });
});

describe('buildRelease', () => {
  it('builds assets, parts and a valid manifest', () => {
    const { src, out } = makePack();
    const r = buildRelease({ pack: 'public', version: '2026.12.01', src, out, partMax: 1000, auditFn: okAudit, auditRoot: path.dirname(path.dirname(src)) });
    const m = JSON.parse(fs.readFileSync(path.join(r.dir, 'pack-manifest.json'), 'utf8'));
    expect(path.basename(r.dir)).toBe('public-2026.12.01');
    expect(m).toMatchObject({ schema: 1, pack: 'public', version: '2026.12.01' });
    expect(Number.isNaN(Date.parse(m.created))).toBe(false);
    expect(m.files.map((f) => f.path)).toEqual(walkPack(src));
    expect(m.files.map((f) => f.path)).not.toContain('Thumbs.db');
    expect(m.files.some((f) => f.path.endsWith('.partial'))).toBe(false);
    expect(m.totalBytes).toBe(m.files.reduce((a, f) => a + f.size, 0));
    const names = m.files.flatMap((f) => f.parts.map((p) => p.asset));
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(fs.readdirSync(r.dir).sort()).toEqual([...names, 'pack-manifest.json'].sort());
    for (const f of m.files) {
      expect(isSafeRelPath(f.path)).toBe(true);
      expect(f.path).not.toContain('\\');
      const orig = fs.readFileSync(path.join(src, ...f.path.split('/')));
      expect(f.sha256).toBe(sha(orig));
      expect(f.size).toBe(orig.length);
      const joined = Buffer.concat(f.parts.map((p) => {
        const b = fs.readFileSync(path.join(r.dir, p.asset));
        expect(b.length).toBe(p.size);
        expect(sha(b)).toBe(p.sha256);
        return b;
      }));
      expect(joined.equals(orig)).toBe(true);
    }
    const big = m.files.find((f) => f.path === 'video/a b.mp4');
    expect(big.parts.map((p) => p.asset)).toEqual(['video__a_b.mp4.part001', 'video__a_b.mp4.part002', 'video__a_b.mp4.part003', 'video__a_b.mp4.part004']);
    expect(m.files.find((f) => f.path === 'audio/tone.wav').parts).toHaveLength(1);
    expect(r.parts).toBe(names.length);
  });

  it('re-running replaces the output folder', () => {
    const { src, out } = makePack();
    const o = { pack: 'public', version: '1.0', src, out, auditFn: okAudit, auditRoot: path.dirname(path.dirname(src)) };
    const r = buildRelease(o);
    fs.writeFileSync(path.join(r.dir, 'stale.bin'), 'x');
    buildRelease(o);
    expect(fs.existsSync(path.join(r.dir, 'stale.bin'))).toBe(false);
  });

  it('refuses a public pack with a private marker in a file name', () => {
    const { src, out } = makePack({ 'video/secret-clip.mp4': 'x' });
    expect(() => buildRelease({ pack: 'public', src, out, auditFn: okAudit, markerFn, auditRoot: path.dirname(path.dirname(src)) })).toThrow(/private marker/);
    expect(fs.existsSync(out)).toBe(false);
  });

  it('refuses a public release from a private pack path', () => {
    const root = tmp();
    const src = path.join(root, 'packs', 'private');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'a.txt'), 'x');
    expect(() => buildRelease({ pack: 'public', src, out: path.join(root, 'out'), auditFn: okAudit, auditRoot: root })).toThrow(/private pack path/);
  });

  it('refuses when the audit fails or checks 0 files', () => {
    const { src, out } = makePack();
    const root = path.dirname(path.dirname(src));
    expect(() => buildRelease({ pack: 'public', src, out, auditRoot: root, auditFn: () => ({ ok: false, errors: ['x: no ledger entry'], checked: 1 }) })).toThrow(/audit failed/);
    expect(() => buildRelease({ pack: 'public', src, out, auditRoot: root, auditFn: () => ({ ok: true, errors: [], checked: 0 }) })).toThrow(/0 files/);
    expect(fs.existsSync(out)).toBe(false);
  });

  it('the real audit fails on a temp tree without ledger entries (CLI exits 1)', () => {
    const { src, out } = makePack();
    const r = spawnSync(process.execPath, [TOOL, '--pack', 'public', '--src', src, '--out', out], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(fs.existsSync(out)).toBe(false);
  });

  it('private pack builds without the audit', () => {
    const { src, out } = makePack({ 'video/secret-clip.mp4': 'x' });
    const r = buildRelease({ pack: 'private', version: '9', src, out, partMax: 1000 });
    expect(r.manifest.pack).toBe('private');
    expect(r.files).toBe(walkPack(src).length);
  });
});
