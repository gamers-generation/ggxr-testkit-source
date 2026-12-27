// SPDX-License-Identifier: GPL-3.0-only
// "Your own media" (4.8): scan user-chosen folders into extra media items. Works in both flavours (the user's own files).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MediaItem } from '../core/types';
import { OWN_EXTENSIONS, ownItem } from '../core/media/mymedia';
import type { Probe } from '../core/media/probe';

export { OWN_EXTENSIONS };

export const OWN_MAX_FILES = 2000;
export const OWN_MAX_DEPTH = 4;

export const shortHash = (s: string, n = 10): string => crypto.createHash('sha1').update(s).digest('hex').slice(0, n);

/** Stable id for a folder (used in ggxr-media://own/<hash>/...). Case-insensitive on Windows. */
export function folderHash(dir: string): string {
  const abs = path.resolve(dir);
  return shortHash(process.platform === 'win32' ? abs.toLowerCase() : abs, 8);
}

export interface OwnScan { hash: string; dir: string; items: MediaItem[]; truncated: boolean }

/** Item `variants[].file` is relative to the folder (the caller rewrites it to an ggxr-media://own/<hash>/ URL). */
export function scanOwnFolder(dir: string, probed?: (file: string, bytes: number, mtimeMs: number) => Probe | undefined): OwnScan {
  const root = path.resolve(dir);
  const hash = folderHash(root);
  const items: MediaItem[] = [];
  let truncated = false;
  const walk = (cur: string, depth: number): void => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (items.length >= OWN_MAX_FILES) { truncated = true; return; }
      const full = path.join(cur, e.name);
      if (e.isDirectory()) { if (depth < OWN_MAX_DEPTH && !e.name.startsWith('.')) walk(full, depth + 1); continue; }
      if (!e.isFile()) continue;
      if (!OWN_EXTENSIONS[path.extname(e.name).toLowerCase()]) continue;
      let bytes = 0;
      let mtimeMs = 0;
      try { const st = fs.statSync(full); bytes = st.size; mtimeMs = st.mtimeMs; } catch { continue; }
      const rel = path.relative(root, full).split(path.sep).join('/');
      items.push(ownItem({ id: `own:${shortHash(full.toLowerCase())}`, name: e.name, file: rel, bytes, probe: probed?.(full, bytes, mtimeMs) }));
    }
  };
  walk(root, 0);
  return { hash, dir: root, items, truncated };
}
