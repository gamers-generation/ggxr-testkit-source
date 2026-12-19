// SPDX-License-Identifier: GPL-3.0-only
// Put a fully downloaded (or copied) pack into place. manifest.json goes in LAST, so a half-installed pack is never discovered.
import fs from 'node:fs';
import path from 'node:path';
import type { Flavor, PackReleaseManifest } from '../../core/types';
import { validateManifest } from '../media-pack';
import { normalizeFlavor } from '../../core/flavor';
import { DistError } from './http';
import { atomicWrite, isFile, pruneEmptyDirs } from './util';

export const DOWNLOAD_DIR = '.download';
export const PACK_META = '.ggxr-pack.json';
export const PACK_LIST = '.pack-manifest.json';

export interface PackMeta { pack: Flavor; version: string; source: 'download' | 'folder'; installed: string }

export interface StagedFile {
  path: string;
  /** A verified file waiting in the download folder, or null when the right file is already in place. */
  staged: string | null;
}

export function readPackMeta(dir: string): PackMeta | null {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(path.join(dir, PACK_META), 'utf8'));
    if (typeof v !== 'object' || v === null) return null;
    const r = v as Record<string, unknown>;
    const pack = normalizeFlavor(r.pack); // an older install says 'private'
    if (!pack || typeof r.version !== 'string') return null;
    if (r.source !== 'download' && r.source !== 'folder') return null;
    return { pack, version: r.version, source: r.source, installed: typeof r.installed === 'string' ? r.installed : '' };
  } catch { return null; }
}

export function readPackList(dir: string): PackReleaseManifest | null {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, PACK_LIST), 'utf8')) as PackReleaseManifest;
    return v && v.schema === 1 && Array.isArray(v.files) ? v : null;
  } catch { return null; }
}

function moveInto(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try { fs.renameSync(src, dest); return; } catch { /* the target may exist or be busy: try to replace it */ }
  try {
    fs.rmSync(dest, { force: true });
    fs.renameSync(src, dest);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new DistError(`Could not replace ${path.basename(dest)} (${code ?? 'in use'}). Close the test window and try again`, 'invalid');
  }
}

export interface FinalizeOptions {
  targetDir: string;
  buildFlavor: Flavor;
  manifest: PackReleaseManifest;
  files: StagedFile[];
  source: 'download' | 'folder';
  now?: () => Date;
}

/** Returns the paths removed because the new pack no longer lists them. Throws before touching the pack if the new manifest.json is refused. */
export function finalizePack(o: FinalizeOptions): { removed: string[] } {
  const { targetDir, buildFlavor, manifest } = o;
  const dl = path.join(targetDir, DOWNLOAD_DIR);
  const manifestPath = path.join(targetDir, 'manifest.json');
  const staged = new Map(o.files.map((f) => [f.path, f] as const));
  const mf = staged.get('manifest.json');
  if (!mf) throw new DistError('manifest.json is missing from the pack', 'invalid');

  // 1. Check the new manifest.json before changing anything in the pack folder.
  const newManifestFile = mf.staged ?? manifestPath;
  let text: string;
  try { text = fs.readFileSync(newManifestFile, 'utf8'); } catch { throw new DistError('manifest.json could not be read', 'invalid'); }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new DistError('The downloaded manifest.json is not valid JSON', 'invalid'); }
  const pre = validateManifest(raw, buildFlavor);
  if ('error' in pre) throw new DistError(`The pack was refused: ${pre.error}`, 'blocked');
  if (pre.manifest.flavor !== manifest.pack) throw new DistError(`The pack was refused: its manifest.json is for the ${pre.manifest.flavor} pack`, 'blocked');

  const old = readPackList(targetDir);

  // 2. Take the old manifest.json away: from here until the end the pack is not discoverable.
  let manifestSource = mf.staged;
  if (isFile(manifestPath)) {
    if (mf.staged === null) {
      fs.mkdirSync(dl, { recursive: true });
      const keep = path.join(dl, 'manifest.json.keep');
      fs.rmSync(keep, { force: true });
      fs.renameSync(manifestPath, keep);
      manifestSource = keep;
    } else fs.rmSync(manifestPath, { force: true });
  }

  // 3. Bookkeeping files, then every other file, then manifest.json.
  const meta: PackMeta = { pack: manifest.pack, version: manifest.version, source: o.source, installed: (o.now?.() ?? new Date()).toISOString() };
  atomicWrite(path.join(targetDir, PACK_LIST), JSON.stringify(manifest, null, 2));
  atomicWrite(path.join(targetDir, PACK_META), JSON.stringify(meta, null, 2));
  for (const f of o.files) {
    if (f.path === 'manifest.json' || f.staged === null) continue;
    moveInto(f.staged, path.join(targetDir, f.path));
  }
  if (!manifestSource) throw new DistError('manifest.json is missing from the pack', 'invalid');
  moveInto(manifestSource, manifestPath);

  // 4. Check the pack as it now stands.
  const post = validateManifest(raw, buildFlavor, (rel) => isFile(path.join(targetDir, rel)));
  if ('error' in post) {
    fs.rmSync(manifestPath, { force: true });
    throw new DistError(`The pack was refused: ${post.error}`, 'blocked');
  }

  // 5. Only now remove what the previous version had and this one does not.
  const removed: string[] = [];
  if (old) {
    const keepSet = new Set(manifest.files.map((f) => f.path.toLowerCase()));
    for (const f of old.files) {
      if (keepSet.has(f.path.toLowerCase())) continue;
      const p = path.join(targetDir, f.path);
      try { fs.rmSync(p, { force: true }); removed.push(f.path); pruneEmptyDirs(path.dirname(p), targetDir); } catch { /* a stale file that cannot be removed is harmless */ }
    }
  }
  try { fs.rmSync(dl, { recursive: true, force: true }); } catch { /* leftovers are cleaned next time */ }
  return { removed };
}
