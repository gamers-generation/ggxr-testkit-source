// SPDX-License-Identifier: GPL-3.0-only
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildCredits, parseLedger } from './credits';
import { MediaState } from './media-state';
import { parseSettings, addOwnFolder, removeOwnFolder } from './media-settings';
import { scanOwnFolder } from './own-media';

let tmp: string;
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-ms-')); });
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const manifest = (flavor: string) => ({
  version: 1, flavor, generated: '', items: [
    { id: 'pub', title: 'Public clip', kind: 'video', purpose: '', tags: [], loop: true, licenseId: 'CC0', variants: [{ file: 'v/pub.mp4', codec: 'h264', mime: 'video/mp4', hdr: false, bytes: 5 }] },
    { id: 'loc', title: 'Local clip', kind: 'video', purpose: '', tags: [], loop: true, licenseId: 'local', variants: [{ file: 'v/loc.mp4', codec: 'h264', mime: 'video/mp4', hdr: false, bytes: 5 }] },
  ],
});

function makePack(name: string, flavor: string): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'v'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'v', 'pub.mp4'), 'hello');
  fs.writeFileSync(path.join(dir, 'v', 'loc.mp4'), 'world');
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest(flavor)));
  fs.writeFileSync(path.join(dir, 'LICENSES.json'), JSON.stringify({ version: 1, files: { CC0: { license: 'CC0', attribution: 'Blender Foundation', source: 'https://example.org' } } }));
  return dir;
}

describe('own media scan', () => {
  it('finds media files only, with own:<hash> ids, tags and licence', () => {
    const d = path.join(tmp, 'own');
    fs.mkdirSync(path.join(d, 'sub'), { recursive: true });
    for (const f of ['a.mp4', 'b.MKV', 'c.webm', 'd.mov', 'e.m4a', 'f.mp3', 'g.wav', 'h.flac', 'i.opus', 'sub/j.mp4', 'notes.txt', 'img.png']) fs.writeFileSync(path.join(d, f), 'x');
    const s = scanOwnFolder(d);
    expect(s.items.length).toBe(10);
    for (const it of s.items) {
      expect(it.id).toMatch(/^own:[0-9a-f]{10}$/);
      expect(it.tags).toEqual(it.kind === 'audio' ? ['own', 'music'] : ['own']);
      expect(it.licenseId).toBe('own');
    }
    expect(s.items.find((i) => i.title === 'j')?.variants[0].file).toBe('sub/j.mp4');
    expect(s.items.find((i) => i.title === 'e')?.kind).toBe('audio');
    expect(new Set(s.items.map((i) => i.id)).size).toBe(10);
  });
});

describe('MediaState', () => {
  it('loads a user-chosen pack, rewrites files to ggxr-media:// URLs and lists own items (public build)', () => {
    const pack = makePack('packA', 'public');
    const own = path.join(tmp, 'own2');
    fs.mkdirSync(own);
    fs.writeFileSync(path.join(own, 'my song.mp3'), 'abc');
    const ms = new MediaState({ flavor: 'public', settingsFile: path.join(tmp, 'settingsA.json'), env: {} });
    ms.reload();
    expect(ms.info().packDir).toBeNull();
    expect(ms.setPackDir(pack)).toBeNull();
    ms.addOwn(own);
    const info = ms.info();
    expect(info.packDir).toBe(path.normalize(pack));
    expect(info.packItems).toBe(1); // the local-licensed item is dropped in a public build
    expect(info.packBytes).toBe(5);
    expect(info.ownItems).toBe(1);
    const items = ms.rendererItems();
    expect(items.map((i) => i.id)[0]).toBe('pub');
    expect(items[0].variants[0].file).toBe('ggxr-media://public/v/pub.mp4');
    expect(items[1].variants[0].file).toMatch(/^ggxr-media:\/\/own\/[0-9a-f]{8}\/my%20song\.mp3$/);
    expect(ms.roots().packs.get('public')).toBe(path.normalize(pack));
    expect(ms.roots().own.size).toBe(1);
    // persisted
    const again = new MediaState({ flavor: 'public', settingsFile: path.join(tmp, 'settingsA.json'), env: {} });
    again.reload();
    expect(again.info().packItems).toBe(1);
    expect(again.info().ownFolders.length).toBe(1);
  });
  it('a public build refuses a local pack folder (manifest or path)', () => {
    const loc = makePack('packB', 'local');
    const ms = new MediaState({ flavor: 'public', settingsFile: path.join(tmp, 'settingsB.json'), env: {} });
    ms.reload();
    expect(ms.setPackDir(loc)).toContain('no usable media pack');
    expect(ms.info().packDir).toBeNull();
    expect(ms.info().warnings.join(' ')).toContain('refuses a local-media pack');
    const pathLike = path.join(tmp, 'x', 'packs', 'local');
    expect(ms.setPackDir(pathLike)).toContain('does not use a local-media');
  });
  it('a local-media build loads a local pack and lists credits with the local note', () => {
    const loc = makePack('packC', 'local');
    const ms = new MediaState({ flavor: 'local', settingsFile: path.join(tmp, 'settingsC.json'), env: {} });
    ms.reload();
    expect(ms.setPackDir(loc)).toBeNull();
    expect(ms.info().packItems).toBe(2);
    const c = ms.credits();
    expect(c.find((r) => r.id === 'pub')).toMatchObject({ license: 'CC0', attribution: 'Blender Foundation', scope: 'public' });
    expect(c.find((r) => r.id === 'loc')).toMatchObject({ scope: 'local', license: 'local media: not for distribution' });
  });
});

describe('local-media build merges both packs', () => {
  const env = (root: string) => ({ repoRoot: root });
  function layout(name: string, privItems: unknown[], pubItems: unknown[]): string {
    const root = path.join(tmp, name);
    for (const [flavor, items] of [['local', privItems], ['public', pubItems]] as const) {
      const dir = path.join(root, 'media', 'packs', flavor);
      fs.mkdirSync(path.join(dir, 'v'), { recursive: true });
      for (const it of items as { variants: { file: string }[] }[]) fs.writeFileSync(path.join(dir, it.variants[0].file), flavor);
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ version: 1, flavor, generated: '', items }));
      fs.writeFileSync(path.join(dir, 'LICENSES.json'), JSON.stringify({ version: 1, files: { CC0: { license: 'CC0', attribution: 'Blender Foundation' } } }));
    }
    return root;
  }
  const mk = (id: string, file: string, licenseId: string) => ({ id, title: id, kind: 'video', purpose: '', tags: [], loop: false, licenseId, variants: [{ file, codec: 'h264', mime: 'video/mp4', hdr: false, bytes: 1 }] });

  it('loads local + public, resolves each item to its own pack, local wins on a clash', () => {
    const root = layout('merge1', [mk('mv', 'v/mv.mp4', 'local'), mk('dup', 'v/dup-loc.mp4', 'local'), mk('gen', 'v/gen-loc.mp4', 'generated')], [mk('bbb', 'v/bbb.mp4', 'CC0'), mk('dup', 'v/dup-pub.mp4', 'CC0'), mk('gen', 'v/gen-pub.mp4', 'generated')]);
    const ms = new MediaState({ flavor: 'local', settingsFile: path.join(tmp, 'sM1.json'), env: env(root) });
    ms.reload();
    const info = ms.info();
    expect(info.packs.map((p) => `${p.name}:${p.items}`)).toEqual(['local:3', 'public:3']);
    expect(info.shared).toBe(1);
    expect(info.packItems).toBe(4); // mv, dup, gen, bbb
    expect(info.warnings.filter((w) => w.includes('id clash')).length).toBe(1); // only "dup"; "gen" is shared
    expect(info.warnings.join(' ')).toContain('id clash "dup"');
    expect(info.warnings.join(' ')).not.toContain('"gen"');
    const byId = new Map(ms.rendererItems().map((i) => [i.id, i.variants[0].file]));
    expect(byId.get('mv')).toBe('ggxr-media://local/v/mv.mp4');
    expect(byId.get('bbb')).toBe('ggxr-media://public/v/bbb.mp4');
    expect(byId.get('dup')).toBe('ggxr-media://local/v/dup-loc.mp4');
    expect(byId.get('gen')).toBe('ggxr-media://local/v/gen-loc.mp4');
    expect([...ms.roots().packs.keys()].sort()).toEqual(['local', 'public']);
    const credits = ms.credits();
    expect(credits.find((c) => c.id === 'bbb')).toMatchObject({ scope: 'public', license: 'CC0', attribution: 'Blender Foundation' });
    expect(credits.find((c) => c.id === 'mv')).toMatchObject({ scope: 'local', license: 'local media: not for distribution' });
  });
  it('the public build loads the public pack only and never the local one', () => {
    const root = layout('merge2', [mk('mv', 'v/mv.mp4', 'local')], [mk('bbb', 'v/bbb.mp4', 'CC0')]);
    const ms = new MediaState({ flavor: 'public', settingsFile: path.join(tmp, 'sM2.json'), env: env(root) });
    ms.reload();
    expect(ms.info().packs.map((p) => p.name)).toEqual(['public']);
    expect(ms.rendererItems().map((i) => i.id)).toEqual(['bbb']);
    expect([...ms.roots().packs.keys()]).toEqual(['public']);
    expect(ms.info().searched.every((s) => !/[\\/]packs[\\/](local|private)/i.test(s))).toBe(true);
    expect(ms.credits().every((c) => c.scope === 'public')).toBe(true);
  });
  it('an unknown-licence track loads and is credited in the local-media build only', () => {
    const track = { ...mk('trk', 'v/trk.opus', 'unknown'), kind: 'audio' };
    const root = layout('merge4', [track], [mk('bbb', 'v/bbb.mp4', 'CC0'), mk('trk2', 'v/trk2.mp4', 'unknown')]);
    const loc = new MediaState({ flavor: 'local', settingsFile: path.join(tmp, 'sM4.json'), env: env(root) });
    loc.reload();
    expect(loc.rendererItems().map((i) => i.id).sort()).toEqual(['bbb', 'trk']); // the unknown item in the public pack is dropped
    expect(loc.rendererItems().find((i) => i.id === 'trk')?.variants[0].file).toBe('ggxr-media://local/v/trk.opus');
    expect(loc.credits().find((c) => c.id === 'trk')).toMatchObject({ scope: 'local', license: 'licence unknown: local media only, not for distribution' });
    const pub = new MediaState({ flavor: 'public', settingsFile: path.join(tmp, 'sM4p.json'), env: env(root) });
    pub.reload();
    expect(pub.rendererItems().map((i) => i.id)).toEqual(['bbb']);
    expect(pub.credits().map((c) => c.id)).toEqual(['bbb']);
  });
  it('a local-media build with only the public pack still works', () => {
    const root = layout('merge3', [], [mk('bbb', 'v/bbb.mp4', 'CC0')]);
    fs.rmSync(path.join(root, 'media', 'packs', 'local'), { recursive: true });
    const ms = new MediaState({ flavor: 'local', settingsFile: path.join(tmp, 'sM3.json'), env: env(root) });
    ms.reload();
    expect(ms.info().packs.map((p) => p.name)).toEqual(['public']);
  });
});

describe('credits / settings helpers', () => {
  it('public build credits never mention local items', () => {
    const items = [
      { id: 'p', title: 'P', kind: 'audio' as const, purpose: '', tags: [], loop: false, licenseId: 'local', variants: [] },
      { id: 'o', title: 'O', kind: 'audio' as const, purpose: '', tags: [], loop: false, licenseId: 'own', variants: [] },
    ];
    expect(buildCredits(items, {}, 'public')).toEqual([]);
    expect(buildCredits(items, {}, 'local').length).toBe(1);
  });
  it('an unknown-licence item is credited honestly in the local-media build and never in a public one', () => {
    const items = [{ id: 'trk', title: 'Some Track', kind: 'audio' as const, purpose: '', tags: [], loop: false, licenseId: 'unknown', attribution: 'ignored', variants: [{ file: 'music/trk.opus', codec: 'opus', mime: 'audio/ogg', hdr: false, bytes: 1 }] }];
    const local = buildCredits(items, {}, 'local');
    expect(local).toEqual([{ id: 'trk', title: 'Some Track', scope: 'local', license: 'licence unknown: local media only, not for distribution', attribution: '' }]);
    expect(buildCredits(items, {}, 'public')).toEqual([]);
  });
  it('looks up ledger entries by variant file when licenseId is not a key', () => {
    const ledger = parseLedger(JSON.stringify({ version: 1, files: { 'audio/x.wav': { license: 'generated', attribution: 'GGXR' } } }));
    const rows = buildCredits([{ id: 'x', title: 'X', kind: 'audio', purpose: '', tags: [], loop: false, licenseId: 'generated', variants: [{ file: 'audio/x.wav', codec: 'pcm', mime: 'audio/wav', hdr: false, bytes: 1 }] }], ledger, 'public');
    expect(rows[0]).toMatchObject({ license: 'generated', attribution: 'GGXR' });
  });
  it('settings parse defensively and edit', () => {
    expect(parseSettings('{bad')).toEqual({ ownFolders: [] });
    let s = parseSettings('{"packDir":"D:/p","ownFolders":["a","a",3,"b"]}');
    expect(s).toEqual({ packDir: 'D:/p', ownFolders: ['a', 'b'] });
    s = addOwnFolder(s, 'A/');
    expect(s.ownFolders).toEqual(['a', 'b']);
    s = removeOwnFolder(s, 'a');
    expect(s.ownFolders).toEqual(['b']);
  });
});
