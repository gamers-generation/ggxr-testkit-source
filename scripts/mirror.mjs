// SPDX-License-Identifier: GPL-3.0-only
// Robocopy-style mirror: copy new/changed files (size or mtime differ), skip unchanged ones, delete extras in the destination.
import fs from 'node:fs';
import path from 'node:path';

/** @returns {{ copied: number, skipped: number, removed: number, bytes: number }} */
export function mirrorDir(src, dest, log = () => {}) {
  const stats = { copied: 0, skipped: 0, removed: 0, bytes: 0 };
  const walk = (s, d) => {
    fs.mkdirSync(d, { recursive: true });
    const want = new Set();
    for (const e of fs.readdirSync(s, { withFileTypes: true })) {
      want.add(e.name);
      const sp = path.join(s, e.name);
      const dp = path.join(d, e.name);
      if (e.isDirectory()) { walk(sp, dp); continue; }
      if (!e.isFile()) continue;
      const ss = fs.statSync(sp);
      let same = false;
      try {
        const ds = fs.statSync(dp);
        same = ds.isFile() && ds.size === ss.size && Math.abs(ds.mtimeMs - ss.mtimeMs) < 2000;
      } catch { /* missing */ }
      if (same) { stats.skipped++; continue; }
      fs.copyFileSync(sp, dp);
      fs.utimesSync(dp, ss.atime, ss.mtime);
      stats.copied++;
      stats.bytes += ss.size;
      log(`  copy ${path.relative(src, sp)}`);
    }
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (want.has(e.name)) continue;
      fs.rmSync(path.join(d, e.name), { recursive: true, force: true });
      stats.removed++;
      log(`  remove ${path.relative(dest, path.join(d, e.name))}`);
    }
  };
  walk(src, dest);
  return stats;
}
