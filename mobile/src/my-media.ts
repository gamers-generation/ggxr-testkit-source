// SPDX-License-Identifier: GPL-3.0-only
// "My media" on Android: the MyMedia plugin (system file picker, app-private storage) behind the shared section
// (core/ui/mymedia.ts). Headers are probed here with the same parser as the desktop app.
import { registerPlugin } from '@capacitor/core';
import { ANDROID_LIMITS, ownItem, titleOf, type AddResult, type CopyProgress, type MyMediaApi, type MyMediaState } from '../../core/media/mymedia';
import { probeMedia, type Probe } from '../../core/media/probe';
import type { MediaItem } from '../../core/types';
import { MY_MEDIA_KEY } from './my-media-store';

export interface NativeFile { kind: 'video' | 'music'; name: string; path: string; bytes: number; mtime: number }
export interface MyMediaNative {
  list(): Promise<{ files: NativeFile[]; usedBytes: number }>;
  pick(): Promise<AddResult>;
  cancel(): Promise<void>;
  read(o: { kind: string; name: string; offset: number; length: number }): Promise<{ data: string }>;
  remove(o: { kind: string; name: string }): Promise<{ removed: boolean }>;
  addListener(event: 'progress', cb: (p: CopyProgress) => void): Promise<{ remove(): Promise<void> }>;
}

/** Capacitor's local server serves app files under this path. Each part is encoded: names may hold '#' or '?'. */
export const fileUrl = (origin: string, file: string): string => `${origin}/_capacitor_file_${file.split('/').map(encodeURIComponent).join('/')}`;

export const myMediaId = (f: Pick<NativeFile, 'kind' | 'name'>): string => `own:${f.kind}/${f.name}`;

export function toItem(f: NativeFile, origin: string, probe: Probe | undefined): MediaItem {
  return ownItem({ id: myMediaId(f), name: f.name, file: fileUrl(origin, f.path), bytes: f.bytes, ...(probe ? { probe } : {}) });
}

const decode = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export interface Deps {
  native: MyMediaNative;
  origin(): string;
  storage: Pick<Storage, 'setItem'>;
  confirm(text: string): boolean;
}

export function createMyMedia({ native, origin, storage, confirm }: Deps): MyMediaApi {
  const probes = new Map<string, Probe>();
  const files = new Map<string, NativeFile>();

  async function probeOf(f: NativeFile): Promise<Probe> {
    const key = `${f.kind}/${f.name}|${f.bytes}|${f.mtime}`;
    let p = probes.get(key);
    if (!p) {
      p = await probeMedia(async (offset, length) => decode((await native.read({ kind: f.kind, name: f.name, offset, length })).data), f.bytes);
      probes.set(key, p);
    }
    return p;
  }

  async function state(): Promise<MyMediaState> {
    const r = await native.list();
    files.clear();
    const items: MediaItem[] = [];
    const entries: MyMediaState['entries'] = [];
    for (const f of r.files) {
      const probe = await probeOf(f);
      const item = toItem(f, origin(), probe);
      files.set(item.id, f);
      items.push(item);
      entries.push({ id: item.id, title: item.title, kind: item.kind, bytes: f.bytes, probe });
    }
    storage.setItem(MY_MEDIA_KEY, JSON.stringify(items));
    return { dir: null, usedBytes: r.usedBytes, limits: ANDROID_LIMITS, entries };
  }

  return {
    // No Rescan button here: nothing but the picker can put files in this folder.
    myMediaState: state,
    myMediaRescan: state,
    myMediaAdd: () => native.pick(),
    myMediaCancel: () => { void native.cancel(); },
    async myMediaRemove(id) {
      const f = files.get(id);
      if (!f || !confirm(`Delete "${titleOf(f.name)}" from My media?`)) return false;
      const { removed } = await native.remove({ kind: f.kind, name: f.name });
      if (removed) await state();
      return removed;
    },
    onMyMediaProgress(cb) {
      const handle = native.addListener('progress', cb).catch(() => null);
      return () => { void handle.then((h) => h?.remove()); };
    },
  };
}

export const myMediaApi: MyMediaApi = createMyMedia({
  native: registerPlugin<MyMediaNative>('MyMedia'),
  origin: () => location.origin,
  storage: { setItem: (k, v) => localStorage.setItem(k, v) },
  confirm: (text) => window.confirm(text),
});
