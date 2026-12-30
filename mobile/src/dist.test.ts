// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
vi.mock('@capacitor/core', () => ({ registerPlugin: () => ({}), Capacitor: { isNativePlatform: () => false } }));
import type { PackReleaseManifest } from '../../core/types';
import { createUpdates, nativeClient, PackManager, packItems, updatesUnanswered, type DistNative, type NativePackState, type PackFile } from './dist';
import { packLines } from './pack-ui';
import { mergeMedia, PACK_KEY, savedPack } from './pack-store';

const kv = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } }; };
const sha = 'a'.repeat(64);
const manifest: PackReleaseManifest = {
  schema: 1, pack: 'public', version: '2026.12.29', created: 'x', totalBytes: 30,
  files: [{ path: 'manifest.json', size: 10, sha256: sha, parts: [{ asset: 'manifest.json', size: 10, sha256: sha }] }, { path: 'video/a b.mp4', size: 20, sha256: sha, parts: [{ asset: 'a.mp4', size: 20, sha256: sha }] }],
};
const dl = (n: string) => `https://github.com/gamers-generation/ggxr-media/releases/download/t/${n}`;
const asset = (name: string, size: number) => ({ name, size, browser_download_url: dl(name) });
const releases = [{ tag_name: 'pack-public-2026.12.29', name: 'x', published_at: '2026-12-29T00:00:00Z', assets: [asset('pack-manifest.json', 5), asset('manifest.json', 10), asset('a.mp4', 20)] }];
const media = { items: [{ id: 'a', title: 'A', kind: 'video', variants: [{ file: 'video/a b.mp4' }] }] };

function rig(over: Partial<DistNative> = {}) {
  const asked: string[] = [];
  let state: NativePackState = { dir: '/data/packs/public', busy: false, free: 1e12 };
  const installs: { version: string; files: PackFile[] }[] = [];
  const opened: string[] = [];
  const native: DistNative = {
    info: async () => ({ version: '0.3.0' }),
    getText: async ({ url }) => {
      asked.push(url);
      if (url.endsWith('/ggxr-media/releases')) return { text: JSON.stringify(releases) };
      if (url.endsWith('/releases/latest')) return { text: JSON.stringify({ tag_name: 'v0.4.0', name: 'HPDL 0.4.0', body: 'New', html_url: 'https://github.com/gamers-generation/ggxr-testkit/releases/tag/v0.4.0' }) };
      return { text: JSON.stringify(manifest) };
    },
    packState: async () => state,
    installPack: async (o) => { installs.push(o); state = { ...state, version: o.version, bytes: 30, partial: 0 }; return state; },
    cancelPack: async () => undefined,
    removePack: async () => (state = { dir: state.dir, busy: false, free: 1 }),
    openPage: async ({ url }) => { opened.push(url); },
    addListener: async () => ({ remove: async () => undefined }),
    ...over,
  };
  const store = kv();
  const pack = new PackManager({ native, storage: store, origin: () => 'https://localhost', readJson: async () => media, changed: () => undefined });
  return { native, asked, installs, opened, store, pack };
}

describe('public media pack on Android', () => {
  it('asks nothing until the button is pressed, then installs every file with its address and checksum', async () => {
    const r = rig();
    await r.pack.refresh();
    expect(r.asked).toEqual([]);
    expect(packLines(r.pack.view()).action).toMatch(/^Download \(1\.07 GB\)$/);
    await r.pack.install();
    expect(r.asked).toEqual(['https://api.github.com/repos/gamers-generation/ggxr-media/releases', dl('pack-manifest.json')]);
    expect(r.installs[0].files).toEqual([
      { path: 'manifest.json', size: 10, sha256: sha, parts: [{ url: dl('manifest.json'), size: 10 }] },
      { path: 'video/a b.mp4', size: 20, sha256: sha, parts: [{ url: dl('a.mp4'), size: 20 }] },
    ]);
    expect(r.pack.view()).toMatchObject({ installed: { version: '2026.12.29', items: 1 }, busy: null, error: null });
    expect(savedPack(r.store)[0].variants[0].file).toBe('https://localhost/_capacitor_file_/data/packs/public/video/a%20b.mp4');
  });
  it('does not download the installed version again, and removing takes its clips away', async () => {
    const r = rig();
    await r.pack.install();
    await r.pack.install();
    expect(r.installs.length).toBe(1);
    expect(packLines(r.pack.view()).state).toContain('newest pack');
    await r.pack.remove();
    expect(r.store.m.has(PACK_KEY)).toBe(false);
    expect(r.pack.view().installed).toBeNull();
  });
  it('says why it failed and offers to go on', async () => {
    const r = rig({ installPack: async () => { throw new Error('The connection was lost'); }, packState: async () => ({ dir: '/d', busy: false, free: 1, partial: 5e8 }) });
    await r.pack.install();
    expect(r.pack.view()).toMatchObject({ error: 'The connection was lost', busy: null });
    expect(packLines(r.pack.view())).toEqual({ state: '500.0 MB of 30 kB downloaded so far'.replace('30 kB', '0 kB'), action: 'Continue download' });
  });
  it('the same clip shows once', () => {
    const it1 = (id: string, file: string) => ({ id, variants: [{ file }] }) as never;
    expect(mergeMedia([it1('a', 'big')], [it1('a', 'small'), it1('b', 'x')]).map((i) => [i.id, i.variants[0].file])).toEqual([['a', 'big'], ['b', 'x']]);
    expect(packItems({ items: 'no' }, '/d', 'o')).toEqual([]);
  });
});

describe('update check on Android', () => {
  it('is off until answered, shows a found version again after a restart, and opens only the release page', async () => {
    const r = rig();
    const u = createUpdates(r.native, r.store, '0.3.0', () => undefined);
    expect(updatesUnanswered(r.store)).toBe(true);
    await u.autoCheck();
    expect(r.asked).toEqual([]);
    u.setEnabled(true);
    expect((await u.autoCheck()).info?.version).toBe('0.4.0');
    expect(r.asked).toEqual(['https://api.github.com/repos/gamers-generation/ggxr-testkit/releases/latest']);
    expect((await createUpdates(r.native, r.store, '0.3.0', () => undefined).autoCheck()).info?.version).toBe('0.4.0');
    // Up to date: asks once, then not again that day.
    await createUpdates(r.native, r.store, '0.4.0', () => undefined).autoCheck();
    await createUpdates(r.native, r.store, '0.4.0', () => undefined).autoCheck();
    expect(r.asked.length).toBe(3);
    expect(u.openPage()).toBe(true);
    expect(r.opened).toEqual(['https://github.com/gamers-generation/ggxr-testkit/releases/tag/v0.4.0']);
  });
  it('No is remembered', () => {
    const r = rig();
    createUpdates(r.native, r.store, '0.3.0', () => undefined).setEnabled(false);
    expect(updatesUnanswered(r.store)).toBe(false);
  });
  it('a 404 reads as "nothing published yet"', async () => {
    const c = nativeClient({ getText: async () => { throw new Error('HTTP 404: not found on GitHub'); } });
    await expect(c.getJson('https://api.github.com/x')).rejects.toMatchObject({ status: 404 });
  });
});
