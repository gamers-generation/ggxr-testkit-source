// SPDX-License-Identifier: GPL-3.0-only
// Update check and public media pack on Android. Finding and checking a release is the desktop app's code
// (app/dist/releases.ts, app/dist/update.ts); the requests and the files are the Dist plugin's (DistPlugin.kt).
// Nothing goes out unless the user pressed a button here or turned the check at start on.
import { registerPlugin } from '@capacitor/core';
import { PUBLIC_PACK_HINT, resolveDist, type ResolvedDist } from '../../app/dist/config';
import { DistError, type JsonClient } from '../../app/dist/errors';
import { findPackRelease } from '../../app/dist/releases';
import { UpdateController } from '../../app/dist/update';
import type { UpdateState } from '../../app/shared';
import type { MediaItem } from '../../core/types';
import { fileUrl } from './my-media';
import { PACK_KEY } from './pack-store';

export interface PackFile { path: string; size: number; sha256: string; parts: { url: string; size: number }[] }
export interface NativePackState { dir: string; busy: boolean; free: number; version?: string; bytes?: number; partial?: number; cancelled?: boolean }
export interface PackProgress { done: number; total: number; file: string }
export interface DistNative {
  info(): Promise<{ version: string }>;
  getText(o: { url: string }): Promise<{ text: string }>;
  packState(): Promise<NativePackState>;
  installPack(o: { version: string; files: PackFile[] }): Promise<NativePackState>;
  cancelPack(): Promise<void>;
  removePack(): Promise<NativePackState>;
  openPage(o: { url: string }): Promise<void>;
  addListener(event: 'packProgress', cb: (p: PackProgress) => void): Promise<{ remove(): Promise<void> }>;
}
export const Dist = registerPlugin<DistNative>('Dist');

const text = (e: unknown): string => (e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e));

export function nativeClient(native: Pick<DistNative, 'getText'>): JsonClient {
  return {
    async getJson(url) {
      let body: string;
      try { body = (await native.getText({ url })).text; } catch (e) {
        const m = text(e);
        throw new DistError(m, 'http', /\b404\b/.test(m) ? 404 : undefined);
      }
      try { return JSON.parse(body) as unknown; } catch { throw new DistError('GitHub sent something unexpected', 'invalid'); }
    },
  };
}

// ---- update check --------------------------------------------------------------------------------------------------------
export const UPDATES_KEY = 'ggxr.android.updates.v1';
interface Saved { enabled?: boolean; seen?: boolean; last?: number }
type KV = Pick<Storage, 'getItem' | 'setItem'>;
const read = (s: KV): Saved => { try { const v = JSON.parse(s.getItem(UPDATES_KEY) ?? '{}') as Saved; return typeof v === 'object' && v ? v : {}; } catch { return {}; } };
const write = (s: KV, p: Saved): void => { try { s.setItem(UPDATES_KEY, JSON.stringify({ ...read(s), ...p })); } catch { /* this session only */ } };

/** The user has not said yet whether the app may look for updates when it starts. */
export const updatesUnanswered = (s: KV): boolean => read(s).enabled === undefined;

export function createUpdates(native: DistNative, storage: KV, version: string, emit: (s: UpdateState) => void, cfg: ResolvedDist = resolveDist([])): UpdateController {
  return new UpdateController({
    flavor: 'public', mode: 'zip', version, cfg, http: nativeClient(native), emit,
    settings: {
      enabled: () => read(storage).enabled === true,
      noticeSeen: () => read(storage).seen === true,
      setEnabled: (on) => write(storage, { enabled: on, ...(on ? { seen: true } : {}) }),
      last: () => read(storage).last,
      markChecked: (last) => write(storage, { last }),
    },
    openExternal: (url) => { void native.openPage({ url }).catch(() => undefined); },
  });
}

// ---- public media pack ------------------------------------------------------------------------------------------------------
export interface PackView {
  installed: { version: string; bytes: number; items: number } | null;
  /** Newest pack found on GitHub, once asked. */
  latest: { version: string; bytes: number } | null;
  /** What this app version knew about when it was built: shown before anything is asked. */
  hint: { version: string; bytes: number };
  partial: number;
  busy: 'asking' | 'downloading' | null;
  progress: PackProgress | null;
  error: string | null;
}

export interface PackDeps {
  native: DistNative;
  storage: Pick<Storage, 'setItem' | 'removeItem'>;
  origin(): string;
  /** Reads a JSON file of the installed pack through the app's own local server. */
  readJson(url: string): Promise<unknown>;
  changed(v: PackView): void;
  cfg?: ResolvedDist;
}

/** The installed pack's items with addresses the test pages can play. */
export function packItems(manifest: unknown, dir: string, origin: string): MediaItem[] {
  const items = (manifest as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return (items as MediaItem[]).filter((i) => typeof i?.id === 'string' && Array.isArray(i.variants))
    .map((i) => ({ ...i, variants: i.variants.map((v) => ({ ...v, file: fileUrl(origin, `${dir}/${v.file}`) })) }));
}

export class PackManager {
  private v: PackView = { installed: null, latest: null, hint: PUBLIC_PACK_HINT, partial: 0, busy: null, progress: null, error: null };
  private cfg: ResolvedDist;
  private stopped = false;
  constructor(private d: PackDeps) {
    this.cfg = d.cfg ?? resolveDist([]);
    void d.native.addListener('packProgress', (progress) => { if (this.v.busy) this.set({ busy: 'downloading', progress }); }).catch(() => undefined);
  }
  view(): PackView { return this.v; }
  private set(p: Partial<PackView>): void { this.v = { ...this.v, ...p }; this.d.changed(this.v); }

  /** Read what is installed and publish its items to the test pages. */
  async refresh(): Promise<void> {
    try { await this.apply(await this.d.native.packState()); } catch { /* older shell or browser preview: nothing installed */ }
  }

  private async apply(s: NativePackState): Promise<void> {
    let installed: PackView['installed'] = null;
    if (s.version !== undefined) {
      const items = packItems(await this.d.readJson(fileUrl(this.d.origin(), `${s.dir}/manifest.json`)).catch(() => null), s.dir, this.d.origin());
      installed = { version: s.version, bytes: s.bytes ?? 0, items: items.length };
      this.d.storage.setItem(PACK_KEY, JSON.stringify(items));
    } else this.d.storage.removeItem(PACK_KEY);
    this.set({ installed, partial: s.partial ?? 0 });
  }

  /** Ask GitHub for the newest pack, then download it (or what is new in it). */
  async install(): Promise<void> {
    if (this.v.busy) return;
    this.stopped = false;
    this.set({ busy: 'asking', error: null, progress: null });
    try {
      const rel = await findPackRelease(nativeClient(this.d.native), this.cfg, 'public', 'public');
      if (!rel) throw new Error('No media pack has been published yet');
      this.set({ latest: { version: rel.version, bytes: rel.totalBytes } });
      if (this.stopped) return;
      if (this.v.installed?.version === rel.version) return;
      const files = rel.manifest.files.map((f) => ({ path: f.path, size: f.size, sha256: f.sha256, parts: f.parts.map((p) => ({ url: rel.urls.get(p.asset)!, size: p.size })) }));
      this.set({ busy: 'downloading' });
      await this.apply(await this.d.native.installPack({ version: rel.version, files }));
    } catch (e) {
      const error = text(e);
      await this.refresh();
      this.set({ error });
    } finally { this.set({ busy: null, progress: null }); }
  }

  cancel(): void { this.stopped = true; void this.d.native.cancelPack().catch(() => undefined); }

  async remove(): Promise<void> {
    if (this.v.busy) return;
    try { await this.apply(await this.d.native.removePack()); this.set({ error: null }); } catch (e) { this.set({ error: text(e) }); }
  }
}

