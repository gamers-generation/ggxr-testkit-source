// SPDX-License-Identifier: GPL-3.0-only
// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { audit, auditBlockedTree } from './license-audit.mjs';
import { BLOCKED, blockedName, blockedPhrase, phraseHash, tokenHash } from './blocked-media.mjs';

const dirs = [];
function fixture({ pub = {}, priv = {}, ledger = {}, mkPub = true, pubManifest, privManifest, publicSources, sources } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-audit-'));
  dirs.push(root);
  const put = (base, files) => {
    for (const [n, c] of Object.entries(files)) {
      const p = path.join(root, 'packs', base, n);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, c);
    }
  };
  if (mkPub) fs.mkdirSync(path.join(root, 'packs', 'public'), { recursive: true });
  put('public', pub);
  put('private', priv);
  const wj = (rel, o) => o && fs.writeFileSync(path.join(root, rel), JSON.stringify(o));
  if (pubManifest) wj('packs/public/manifest.json', pubManifest);
  if (privManifest) { fs.mkdirSync(path.join(root, 'packs', 'private'), { recursive: true }); wj('packs/private/manifest.json', privManifest); }
  wj('public-sources.json', publicSources);
  wj('sources.json', sources);
  const lf = path.join(root, 'LICENSES.json');
  fs.writeFileSync(lf, JSON.stringify({ version: 1, files: ledger }));
  return { root, ledger: lf };
}
const markerFn = (t) => (/secret-clip/i.test(t) ? 'secret-clip' : null); // stand-in for the hashed marker list
const ok = { source: 'generated', license: 'generated', attribution: 'GGXR' };
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true });
});

describe('license-audit', () => {
  it('passes for empty and missing public pack', () => {
    expect(audit({ ...fixture(), flavor: 'public' })).toMatchObject({ ok: true, checked: 0 });
    expect(audit({ ...fixture({ mkPub: false }), flavor: 'public' }).ok).toBe(true);
  });
  it('passes for listed file', () => {
    const f = fixture({ pub: { 'audio/a.wav': 'x' }, ledger: { 'audio/a.wav': ok } });
    expect(audit({ ...f, flavor: 'public' })).toMatchObject({ ok: true, checked: 1 });
  });
  it('fails for unlisted file', () => {
    const r = audit({ ...fixture({ pub: { 'a.wav': 'x' } }), flavor: 'public' });
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/no ledger entry/);
  });
  it('fails for bad licence', () => {
    const f = fixture({ pub: { 'a.wav': 'x' }, ledger: { 'a.wav': { ...ok, license: 'CC-BY-NC-4.0' } } });
    expect(audit({ ...f, flavor: 'public' }).errors.join()).toMatch(/not allowed/);
  });
  it('fails for hash collision with private', () => {
    const f = fixture({ pub: { 'a.wav': 'same' }, priv: { 'secret.mkv': 'same' }, ledger: { 'a.wav': ok } });
    const r = audit({ ...f, flavor: 'public' });
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toMatch(/identical to private/);
  });
  it('fails for private marker name', () => {
    const f = fixture({ pub: { 'secret-clip.mp4': 'x' }, ledger: { 'secret-clip.mp4': ok } });
    expect(audit({ ...f, flavor: 'public', markerFn }).errors.join()).toMatch(/private-only marker/);
  });
  it('skips private flavour', () => {
    const r = audit({ ...fixture({ pub: { 'a.wav': 'x' } }), flavor: 'private' });
    expect(r).toMatchObject({ ok: true, skipped: true });
  });

  const sha = (c) => crypto.createHash('sha256').update(c).digest('hex');
  const hdrOk = () => ({ pix_fmt: 'yuv420p10le', color_transfer: 'smpte2084', color_primaries: 'bt2020' });
  const man = (items) => ({ version: 1, flavor: 'public', items });
  const item = (file, extra = {}, v = {}) => ({ id: 'i1', title: 't', kind: 'video', purpose: 'p', tags: [], loop: true, licenseId: 'generated', variants: [{ file, codec: 'hevc', mime: 'x', hdr: false, bytes: 1, ...v }], ...extra });

  it('verifies sha256 and can require it', () => {
    const f = fixture({ pub: { 'a.wav': 'x' }, ledger: { 'a.wav': { ...ok, sha256: sha('y') } } });
    expect(audit({ ...f, flavor: 'public' }).errors.join()).toMatch(/sha256 differs/);
    const g = fixture({ pub: { 'a.wav': 'x' }, ledger: { 'a.wav': ok } });
    expect(audit({ ...g, flavor: 'public', requireSha256: true }).errors.join()).toMatch(/no sha256/);
    const h = fixture({ pub: { 'a.wav': 'x' }, ledger: { 'a.wav': { ...ok, sha256: sha('x') } } });
    expect(audit({ ...h, flavor: 'public', requireSha256: true }).ok).toBe(true);
  });
  it('ignores the pack-root LICENSES.json copy', () => {
    const f = fixture({ pub: { 'a.wav': 'x', 'LICENSES.json': '{}' }, ledger: { 'a.wav': ok } });
    expect(audit({ ...f, flavor: 'public' })).toMatchObject({ ok: true, checked: 1 });
  });
  it('manifest: missing file, missing ledger entry, private licenseId', () => {
    let f = fixture({ pub: { 'a.wav': 'x' }, ledger: { 'a.wav': ok }, pubManifest: man([item('gone.mp4')]) });
    expect(audit({ ...f, flavor: 'public' }).errors.join()).toMatch(/does not exist/);
    f = fixture({ pub: { 'a.wav': 'x' }, ledger: { 'a.wav': ok }, pubManifest: man([item('a.wav', { licenseId: 'private' })]) });
    expect(audit({ ...f, flavor: 'public' }).errors.join()).toMatch(/not public/);
    f = fixture({ pub: { 'a.wav': 'x' }, ledger: { 'a.wav': ok }, pubManifest: man([item('a.wav')]) });
    expect(audit({ ...f, flavor: 'public' }).ok).toBe(true);
  });
  it('rejects a sourcePath or a local path in the public ledger', () => {
    let f = fixture({ pub: { 'a.wav': 'x' }, ledger: { 'a.wav': { ...ok, sourcePath: 'C:/media/clip-a.mp4' } } });
    expect(audit({ ...f, flavor: 'public', markerFn }).errors.join()).toMatch(/sourcePath/);
    f = fixture({ pub: { 'a.wav': 'x' }, ledger: { 'a.wav': { ...ok, source: 'D:\\clips\\clip-a.mp4' } } });
    expect(audit({ ...f, flavor: 'public', markerFn }).errors.join()).toMatch(/local path/);
  });
  it('a non-generated file must come from a public/both source entry or a public-sources item', () => {
    const own = { ...ok, license: 'owned-by-Kenzo', itemId: 'm1', sourceId: 'm1' };
    const sources = (pack) => ({ sources: [{ id: 'm1', pack, path: 'm1.mp3', license: 'owned-by-Kenzo' }] });
    let f = fixture({ pub: { 'a.mp3': 'x' }, ledger: { 'a.mp3': own }, sources: sources('both') });
    expect(audit({ ...f, flavor: 'public', markerFn }).ok).toBe(true);
    f = fixture({ pub: { 'a.mp3': 'x' }, ledger: { 'a.mp3': own }, sources: sources('private') });
    expect(audit({ ...f, flavor: 'public', markerFn }).errors.join()).toMatch(/pack=private/);
    f = fixture({ pub: { 'a.mp3': 'x' }, ledger: { 'a.mp3': own }, sources: { sources: [] } });
    expect(audit({ ...f, flavor: 'public', markerFn }).errors.join()).toMatch(/no public\/both source entry/);
    f = fixture({ pub: { 'a.mp3': 'x' }, ledger: { 'a.mp3': { ...own, sourceId: 'dl1' } }, publicSources: { items: [{ id: 'dl1', license: 'CC-BY-4.0' }] } });
    expect(audit({ ...f, flavor: 'public', markerFn }).ok).toBe(true);
  });
  it('the overlay may only hold pack=private entries', () => {
    const f = fixture({});
    const ov = path.join(f.root, 'overlay-sources.json');
    fs.writeFileSync(ov, JSON.stringify({ sources: [{ id: 'clip-a', pack: 'private' }, { id: 'clip-b', pack: 'both' }] }));
    const r = audit({ ...f, flavor: 'public', overlaySourcesFile: ov });
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/"clip-b"/);
  });
  it('shipUnmodifiedOnly must match the downloaded original', () => {
    const entry = { ...ok, license: 'CC-BY-4.0', shipUnmodifiedOnly: true, sourceId: 'dl1' };
    let f = fixture({ pub: { 'a.mp4': 'orig' }, ledger: { 'a.mp4': entry }, publicSources: { items: [{ id: 'dl1', license: 'CC-BY-4.0', sha256: sha('orig') }] } });
    expect(audit({ ...f, flavor: 'public' }).ok).toBe(true);
    f = fixture({ pub: { 'a.mp4': 'trimmed' }, ledger: { 'a.mp4': entry }, publicSources: { items: [{ id: 'dl1', license: 'CC-BY-4.0', sha256: sha('orig') }] } });
    expect(audit({ ...f, flavor: 'public' }).errors.join()).toMatch(/not byte-identical/);
    f = fixture({ pub: { 'a.mp4': 'orig' }, ledger: { 'a.mp4': entry } });
    expect(audit({ ...f, flavor: 'public' }).errors.join()).toMatch(/no public-sources.json entry/);
  });
  it('HDR variants must ffprobe as 10-bit PQ BT.2020', () => {
    const mk = (v) => fixture({ pub: { 'h.mp4': 'x' }, ledger: { 'h.mp4': ok }, pubManifest: man([item('h.mp4', {}, { hdr: true })]) });
    expect(audit({ ...mk(), flavor: 'public', probe: hdrOk }).ok).toBe(true);
    const bad = audit({ ...mk(), flavor: 'public', probe: () => ({ pix_fmt: 'yuv420p', color_transfer: 'bt709', color_primaries: 'bt709' }) });
    expect(bad.errors.join()).toMatch(/flagged hdr/);
    const thrown = audit({ ...mk(), flavor: 'public', probe: () => { throw new Error('nope'); } });
    expect(thrown.errors.join()).toMatch(/ffprobe check failed/);
  });
  it('hash collision allowed only for generated / owned-by-Kenzo private items with the same ledger licence', () => {
    const mkPriv = (lic) => ({ version: 1, flavor: 'private', items: [item('a.wav', { licenseId: lic })] });
    const base = (lic, ledgerLic) => ({ pub: { 'a.wav': 'same' }, priv: { 'a.wav': 'same' }, ledger: { 'a.wav': { ...ok, license: ledgerLic, itemId: 'clip-a' } }, sources: { sources: [{ id: 'clip-a', pack: 'both', license: 'generated' }] }, pubManifest: man([item('a.wav', { licenseId: ledgerLic })]), privManifest: mkPriv(lic) });
    expect(audit({ ...fixture(base('generated', 'generated')), flavor: 'public' }).ok).toBe(true);
    expect(audit({ ...fixture(base('owned-by-Kenzo', 'owned-by-Kenzo')), flavor: 'public' }).ok).toBe(true);
    // private MV/demo/trailer/sfx item: fails even with a "generated" ledger entry
    expect(audit({ ...fixture(base('private', 'generated')), flavor: 'public' }).errors.join()).toMatch(/identical to private/);
    // licence mismatch between private item and public ledger
    expect(audit({ ...fixture(base('generated', 'owned-by-Kenzo')), flavor: 'public' }).errors.join()).toMatch(/identical to private/);
    // no private manifest at all
    expect(audit({ ...fixture({ ...base('generated', 'generated'), privManifest: undefined }), flavor: 'public' }).errors.join()).toMatch(/identical to private/);
  });
});

describe('license-audit: blocked media and unknown licences', () => {
  // A synthetic block list (the real one is hashed): item id "blk-track", title "Blocked Track Title", content "BLOCKED-BYTES".
  const lists = {
    ids: [tokenHash('blk-track')],
    phrases: [phraseHash('Blocked Track Title')],
    files: [crypto.createHash('sha256').update('BLOCKED-BYTES').digest('hex')],
  };
  const gen = { source: 'generated', license: 'generated', attribution: 'GGXR' };
  const own = { source: 'owned-by-Kenzo', license: 'owned-by-Kenzo', attribution: 'x', itemId: 'm1', sourceId: 'm1' };
  const man = (items) => ({ version: 1, flavor: 'public', items });
  const itm = (id, file, extra = {}) => ({ id, title: 't', kind: 'audio', purpose: 'p', tags: [], loop: false, licenseId: 'generated', variants: [{ file, codec: 'opus', mime: 'x', hdr: false, bytes: 1 }], ...extra });
  const run = (f, extra = {}) => audit({ ...f, flavor: 'public', blocked: lists, ...extra });

  it('fails when a public file is named after a blocked item', () => {
    for (const name of ['music/blk-track.opus', 'music/blk-track.m4a', 'x/BLK-TRACK.OPUS']) {
      const f = fixture({ pub: { [name]: 'x' }, ledger: { [name]: gen } });
      expect(run(f).errors.join()).toMatch(/file name is blocked media/);
    }
  });
  it('fails when a public file has the sha256 of a blocked encoding, whatever its name', () => {
    const f = fixture({ pub: { 'audio/innocent.opus': 'BLOCKED-BYTES' }, ledger: { 'audio/innocent.opus': gen } });
    expect(run(f).errors.join()).toMatch(/sha256 .* is blocked media/);
  });
  it('fails when the manifest lists a blocked item id, title or file', () => {
    let f = fixture({ pub: { 'a.opus': 'x' }, ledger: { 'a.opus': gen }, pubManifest: man([itm('blk-track', 'a.opus')]) });
    expect(run(f).errors.join()).toMatch(/manifest item blk-track: blocked media item \(id\)/);
    f = fixture({ pub: { 'a.opus': 'x' }, ledger: { 'a.opus': gen }, pubManifest: man([itm('ok', 'a.opus', { title: "The Blocked Track Title (Extended)" })]) });
    expect(run(f).errors.join()).toMatch(/blocked media item \(title\)/);
  });
  it('fails when a ledger entry or a public source entry names a blocked item', () => {
    let f = fixture({ pub: { 'a.opus': 'x' }, ledger: { 'a.opus': { ...own, itemId: 'blk-track', sourceId: 'blk-track' } }, sources: { sources: [{ id: 'blk-track', pack: 'both', license: 'owned-by-Kenzo' }] } });
    const r = run(f);
    expect(r.errors.join()).toMatch(/ledger entry a\.opus: names blocked media/);
    expect(r.errors.join()).toMatch(/sources\.json: "blk-track" is blocked media/);
    f = fixture({ publicSources: { items: [{ id: 'blk-track', license: 'CC0' }] } });
    expect(run(f).errors.join()).toMatch(/public-sources\.json: "blk-track" is blocked media/);
  });
  it('passes when the blocked item exists only as a private overlay entry', () => {
    const f = fixture({ pub: { 'a.opus': 'x' }, ledger: { 'a.opus': own }, sources: { sources: [{ id: 'm1', pack: 'both', license: 'owned-by-Kenzo' }] } });
    const ov = path.join(f.root, 'overlay-sources.json');
    fs.writeFileSync(ov, JSON.stringify({ sources: [{ id: 'blk-track', pack: 'private', license: 'unknown' }] }));
    expect(run(f, { overlaySourcesFile: ov })).toMatchObject({ ok: true });
  });
  it('fails for a missing, unknown, local or off-list licence (ledger, manifest, public sources)', () => {
    for (const lic of ['unknown', 'local', 'owned-by-somebody', 'CC-BY-NC-4.0']) {
      const f = fixture({ pub: { 'a.opus': 'x' }, ledger: { 'a.opus': { ...gen, license: lic } }, pubManifest: man([itm('i', 'a.opus', { licenseId: lic })]) });
      const e = run(f).errors.join();
      expect(e).toMatch(/not allowed/);
      expect(run(f).ok).toBe(false);
    }
    let f = fixture({ pub: { 'a.opus': 'x' }, ledger: { 'a.opus': { source: 's', attribution: 'a' } } });
    expect(run(f).errors.join()).toMatch(/licence is missing|missing license/);
    f = fixture({ pub: { 'a.opus': 'x' }, ledger: { 'a.opus': gen }, pubManifest: man([itm('i', 'a.opus', { licenseId: 'unknown' })]) });
    expect(run(f).errors.join()).toMatch(/unknown or local only/);
    f = fixture({ pub: { 'a.opus': 'x' }, ledger: { 'a.opus': own }, sources: { sources: [{ id: 'm1', pack: 'both', license: 'unknown' }] } });
    expect(run(f).errors.join()).toMatch(/public source "m1": licence is "unknown"/);
    const used = { ...own, sourceId: 'dl' };
    f = fixture({ pub: { 'a.opus': 'x' }, ledger: { 'a.opus': used }, publicSources: { items: [{ id: 'dl', license: 'CC-BY-NC-4.0' }] } });
    expect(run(f).errors.join()).toMatch(/public-sources\.json: "dl": licence "CC-BY-NC-4\.0" is not allowed/);
    f = fixture({ pub: { 'a.opus': 'x' }, ledger: { 'a.opus': used }, publicSources: { items: [{ id: 'dl' }] } });
    expect(run(f).errors.join()).toMatch(/"dl": licence is missing/);
    // a catalogue entry that no shipped file uses is not judged
    f = fixture({ publicSources: { items: [{ id: 'cand', license: 'CC-BY-NC-ND-4.0' }] } });
    expect(run(f).ok).toBe(true);
  });
  it('the local flavour still passes', () => {
    const f = fixture({ pub: { 'music/blk-track.opus': 'BLOCKED-BYTES' }, ledger: {} });
    expect(audit({ ...f, flavor: 'private', blocked: lists })).toMatchObject({ ok: true, skipped: true });
  });
  it('auditBlockedTree scans names, hashes and ids in text of any tree (exported public tree, pack release, APK bundle)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-blk-'));
    dirs.push(dir);
    const put = (rel, c) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), c); };
    put('ok/readme.md', 'nothing here');
    expect(auditBlockedTree(dir, { lists })).toMatchObject({ ok: true, checked: 1 });
    put('release/music__blk-track.opus', 'x'); // flattened release asset name
    put('release/music__blk-track.opus.part001', 'x'); // split part
    put('www/data.bin', 'BLOCKED-BYTES');
    put('www/manifest.json', '{"id":"blk-track"}');
    put('docs/a.md', 'see "Blocked Track Title (Extended)"');
    const r = auditBlockedTree(dir, { lists });
    expect(r.ok).toBe(false);
    const e = r.errors.join('\n');
    expect(e).toMatch(/release\/music__blk-track\.opus: name matches/);
    expect(e).toMatch(/blk-track\.opus\.part001: name matches/);
    expect(e).toMatch(/www\/data\.bin: content hash matches/);
    expect(e).toMatch(/www\/manifest\.json: text names a blocked media item/);
    expect(e).toMatch(/docs\/a\.md: text names a blocked media item/);
  });
  it('the real hashed list blocks the real id, title and encodings', () => {
    const id = ['music', 'gg', 'theme'].join('-');
    const title = [...'emehT noitareneG sremaG'].reverse().join('') + ' (Extended)'; // built at run time from reversed letters
    expect(blockedName(`music/${id}.opus`)).toBeTruthy();
    expect(blockedName(`audio__${id}.m4a.part001`)).toBeTruthy();
    expect(blockedPhrase(title)).toBeTruthy();
    expect(blockedPhrase('Gamers Generation Mega Theme Pack')).toBeNull();
    expect(BLOCKED.files).toHaveLength(3);
    expect(blockedName('music/music-checkpoint-rain.opus')).toBeNull();
  });
});
