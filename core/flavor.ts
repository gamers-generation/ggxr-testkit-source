// SPDX-License-Identifier: GPL-3.0-only
// Build flavour and pack ids. The second build is the "local-media build": it loads media from a local overlay
// instead of downloading it. Its id is 'local'. The old spelling 'private' is still accepted as an input alias, so
// old settings, pack manifests and pack folders keep loading.
import type { Flavor } from './types';

/** 'local' | 'public' for a valid flavour or pack id (also accepts the legacy alias), else null. */
export function normalizeFlavor(v: unknown): Flavor | null {
  if (v === 'public') return 'public';
  if (v === 'local' || v === 'private') return 'local';
  return null;
}

/** True for a local-media licence id ('local', or the legacy 'private' found in older pack manifests). */
export const isLocalLicense = (id: unknown): boolean => id === 'local' || id === 'private';

/** Folder names a pack can live in under `packs/`. The local pack is `local`; `private` is the legacy folder name. */
export function packDirNames(f: Flavor): string[] { return f === 'public' ? ['public'] : ['local', 'private']; }
