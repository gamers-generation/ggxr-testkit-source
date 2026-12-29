// SPDX-License-Identifier: GPL-3.0-only
// Media state for the main process: settings, pack discovery, own-media folders, renderer item list, credits.
// No electron import (paths are passed in), so it is unit-testable.
import fs from 'node:fs';
import path from 'node:path';
import type { Flavor, MediaItem } from '../core/types';
import type { CreditRow, MediaInfo } from './shared';
import { buildCredits, parseLedger } from './credits';
import { discoverPack, looksLikeLocalPackPath, type DiscoveryEnv, type FsLike, type LoadedPack } from './media-pack';
import { ownUrl, packUrl, type MediaRoots, type PackName } from './media-protocol';
import { addOwnFolder, parseSettings, removeOwnFolder, type MediaSettings } from './media-settings';
import { scanOwnFolder, type OwnScan } from './own-media';
import { cleanParts, ensureMyMedia, ProbeCache, usedBytes } from './my-media';

export interface MediaStateDeps {
  flavor: Flavor;
  settingsFile: string;
  env: Omit<DiscoveryEnv, 'flavor' | 'userDir'>;
  /** The "My media" folder (created here). Absent in most tests. */
  myMediaDir?: string;
}

export const realFs: FsLike = {
  readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } },
  exists(file) { try { return fs.statSync(file).isFile(); } catch { return false; } },
};

interface LoadedNamed { name: PackName; pack: LoadedPack; bytes: number; items: MediaItem[]; /** Items in the pack's manifest (before merge de-duplication). */ count: number }

/** Items that legitimately exist in both packs (generated, owned by Kenzo, CC0 sounds): shared, not a clash. */
const SHARED_LICENSES: readonly string[] = ['generated', 'owned-by-Kenzo', 'CC0'];

/**
 * Public build: the public pack only (it never searches for or loads local media).
 * Local-media build: the local pack AND the public pack, merged (local wins on an id clash, with a warning).
 * Every item resolves to its own pack root through its own ggxr-media://<pack>/ host.
 */
export class MediaState {
  private settings: MediaSettings = { ownFolders: [] };
  private loaded: LoadedNamed[] = [];
  private searched: string[] = [];
  private problems: string[] = [];
  private mergeWarnings: string[] = [];
  private shared = 0;
  private own: OwnScan[] = [];
  private mine: OwnScan | null = null;
  private readonly probes = new ProbeCache();
  private probing: Promise<void> = Promise.resolve();

  constructor(private deps: MediaStateDeps) {}

  reload(): void {
    this.settings = parseSettings(realFs.readText(this.deps.settingsFile));
    const userDir = this.settings.packDir ?? process.env.GGXR_MEDIA_DIR;
    const flavor = this.deps.flavor;
    this.loaded = [];
    this.searched = [];
    this.problems = [];
    this.mergeWarnings = [];
    this.shared = 0;
    // The user-chosen folder overrides the build's own flavour pack only.
    const primary = discoverPack({ ...this.deps.env, flavor, ...(userDir ? { userDir } : {}) }, realFs);
    this.searched.push(...primary.searched);
    this.problems.push(...primary.problems);
    const add = (name: PackName, pack: LoadedPack | null) => {
      if (!pack) return;
      let bytes = 0;
      for (const it of pack.manifest.items) for (const v of it.variants) { try { bytes += fs.statSync(path.join(pack.dir, v.file)).size; } catch { /* checked at discovery */ } }
      this.loaded.push({ name, pack, bytes, items: pack.manifest.items, count: pack.manifest.items.length });
    };
    add(flavor, primary.pack);
    if (flavor === 'local') {
      // The local-media build also loads the public pack (the public CC clips live only there).
      const pub = discoverPack({ ...this.deps.env, flavor: 'public' }, realFs);
      this.searched.push(...pub.searched);
      this.problems.push(...pub.problems);
      add('public', pub.pack);
      const localItems = new Map((this.loaded[0]?.name === 'local' ? this.loaded[0].items : []).map((i) => [i.id, i]));
      const pubLoaded = this.loaded.find((l) => l.name === 'public');
      if (pubLoaded && localItems.size) {
        const kept: MediaItem[] = [];
        for (const it of pubLoaded.items) {
          const mine = localItems.get(it.id);
          if (!mine) kept.push(it);
          else if (SHARED_LICENSES.includes(mine.licenseId) && SHARED_LICENSES.includes(it.licenseId)) this.shared++; // same generated/owned item in both packs: keep the local copy, no warning
          else this.mergeWarnings.push(`id clash "${it.id}": the local item wins, the public one is ignored`);
        }
        pubLoaded.items = kept;
      }
      for (const w of this.mergeWarnings) console.warn(`[media] ${w}`);
    }
    this.scanOwn();
  }

  /** Re-read "My media" and the linked folders (not the packs), then probe any new files. */
  scanOwn(): void {
    const dirs = this.settings.ownFolders.filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
    const mineDir = this.deps.myMediaDir;
    if (mineDir) {
      try { ensureMyMedia(mineDir); } catch (err) { console.warn('[media] could not create My media:', String(err)); }
    }
    const scan = (): void => {
      this.mine = mineDir ? scanOwnFolder(mineDir, this.probes.get) : null;
      // A linked folder that overlaps "My media" must not list the same file twice.
      const seen = new Set(this.mine?.items.map((i) => i.id));
      this.own = dirs.map((d) => scanOwnFolder(d, this.probes.get)).map((o) => ({ ...o, items: o.items.filter((i) => !seen.has(i.id) && !!seen.add(i.id)) }));
    };
    scan();
    const files = this.ownScans().flatMap((o) => o.items.map((i) => path.join(o.dir, i.variants[0].file)));
    this.probing = this.probing.then(async () => {
      const stats = files.flatMap((file) => { try { const s = fs.statSync(file); return [{ file, bytes: s.size, mtimeMs: s.mtimeMs }]; } catch { return []; } });
      if (await this.probes.fill(stats)) scan();
    }).catch((err) => console.warn('[media] probe failed:', String(err)));
  }

  /** Resolves when the user's files have been probed (codec, HDR, length). */
  ready(): Promise<void> { return this.probing; }

  private ownScans(): OwnScan[] { return this.mine ? [this.mine, ...this.own] : this.own; }

  /** The files in "My media", with where each one is on disk. */
  myMedia(): { dir: string; usedBytes: number; entries: { item: MediaItem; path: string; bytes: number }[] } | null {
    const m = this.mine;
    if (!m) return null;
    return { dir: m.dir, usedBytes: usedBytes(m.dir), entries: m.items.map((item) => ({ item, path: path.join(m.dir, item.variants[0].file), bytes: item.variants[0].bytes })) };
  }

  probeOf(file: string): ReturnType<ProbeCache['get']> {
    try { const s = fs.statSync(file); return this.probes.get(file, s.size, s.mtimeMs); } catch { return undefined; }
  }

  rescanMyMedia(): void {
    if (this.deps.myMediaDir) cleanParts(this.deps.myMediaDir);
    this.scanOwn();
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.deps.settingsFile), { recursive: true });
      fs.writeFileSync(this.deps.settingsFile, JSON.stringify(this.settings, null, 2));
    } catch (err) { console.warn('[media] could not save settings:', String(err)); }
  }

  setPackDir(dir: string): string | null {
    if (this.deps.flavor === 'public' && looksLikeLocalPackPath(dir)) return 'a public build does not use a local-media pack folder';
    this.settings = { ...this.settings, packDir: dir };
    this.save();
    this.reload();
    if (this.loaded.length === 0) return `no usable media pack found in ${dir}`;
    return null;
  }
  downloads(): { enabled: boolean; noticeSeen: boolean } { return { enabled: this.settings.downloadsEnabled === true, noticeSeen: this.settings.downloadsNoticeSeen === true }; }
  setDownloads(enabled: boolean): void {
    const { downloadsEnabled: _d, ...rest } = this.settings;
    this.settings = { ...rest, ...(enabled ? { downloadsEnabled: true } : {}), ...(enabled || rest.downloadsNoticeSeen ? { downloadsNoticeSeen: true } : {}) };
    this.save();
  }
  updates(): { enabled: boolean; last: number | undefined } { return { enabled: this.settings.updateChecks === true, last: this.settings.lastUpdateCheck }; }
  setUpdates(enabled: boolean): void {
    const { updateChecks: _u, ...rest } = this.settings;
    this.settings = { ...rest, ...(enabled ? { updateChecks: true } : {}), ...(enabled || rest.downloadsNoticeSeen ? { downloadsNoticeSeen: true } : {}) };
    this.save();
  }
  mediaPromptDone(): boolean { return this.settings.mediaPromptDone === true; }
  setMediaPromptDone(): void { this.settings = { ...this.settings, mediaPromptDone: true }; this.save(); }
  markUpdateCheck(ts: number): void { this.settings = { ...this.settings, lastUpdateCheck: ts }; this.save(); }
  clearPackDir(): void { const { packDir: _p, ...rest } = this.settings; this.settings = rest; this.save(); this.reload(); }
  addOwn(dir: string): void { this.settings = addOwnFolder(this.settings, dir); this.save(); this.reload(); }
  removeOwn(dir: string): void { this.settings = removeOwnFolder(this.settings, dir); this.save(); this.reload(); }

  roots(): MediaRoots {
    return { packs: new Map(this.loaded.map((l) => [l.name, l.pack.dir])), own: new Map(this.ownScans().map((o) => [o.hash, o.dir])) };
  }

  /** Items for the test window: variant files rewritten to ggxr-media:// URLs. */
  rendererItems(): MediaItem[] {
    const out: MediaItem[] = [];
    for (const l of this.loaded) {
      for (const it of l.items) out.push({ ...it, variants: it.variants.map((v) => ({ ...v, file: packUrl(l.name, v.file) })) });
    }
    for (const o of this.ownScans()) {
      for (const it of o.items) out.push({ ...it, variants: it.variants.map((v) => ({ ...v, file: ownUrl(o.hash, v.file) })) });
    }
    return out;
  }

  info(): MediaInfo {
    return {
      flavor: this.deps.flavor,
      packDir: this.loaded[0]?.pack.dir ?? null,
      source: this.loaded[0]?.pack.source ?? null,
      packItems: this.loaded.reduce((n, l) => n + l.items.length, 0),
      packBytes: this.loaded.reduce((n, l) => n + l.bytes, 0),
      packs: this.loaded.map((l) => ({ name: l.name, dir: l.pack.dir, items: l.count, bytes: l.bytes, source: l.pack.source })),
      shared: this.shared,
      warnings: [...this.problems, ...this.mergeWarnings, ...this.loaded.flatMap((l) => l.pack.warnings)],
      searched: this.searched,
      userPackDir: this.settings.packDir ?? null,
      ownFolders: this.own.map((o) => ({ path: o.dir, items: o.items.length, truncated: o.truncated })),
      ownItems: this.ownScans().reduce((n, o) => n + o.items.length, 0),
    };
  }

  credits(): CreditRow[] {
    const rows: CreditRow[] = [];
    for (const l of this.loaded) {
      const dir = l.pack.dir;
      const ledgerText = realFs.readText(path.join(dir, 'LICENSES.json')) ?? realFs.readText(path.join(dir, '..', '..', 'LICENSES.json'));
      rows.push(...buildCredits(l.items, parseLedger(ledgerText), this.deps.flavor));
    }
    return rows.sort((a, b) => (a.scope === b.scope ? a.title.localeCompare(b.title) : a.scope === 'public' ? -1 : 1));
  }
}
