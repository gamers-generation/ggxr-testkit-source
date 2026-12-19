// SPDX-License-Identifier: GPL-3.0-only
// "Copy from folder" (local-media source): copy a pack from a local or network folder into the install location, checking every file.
// Accepts a pack folder (manifest.json, optionally with a pack-manifest.json) or a pack-release output folder (flat assets).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Flavor, PackReleaseFile, PackReleaseManifest } from '../../core/types';
import { looksLikeLocalPackPath } from '../media-pack';
import { normalizeFlavor, packDirNames } from '../../core/flavor';
import { DOWNLOAD_DIR, PACK_LIST, PACK_META, finalizePack, type StagedFile } from './finalize';
import { DistError } from './http';
import { parsePackManifest, isSafePackPath } from './releases';
import { copyHashed, isFile, packTargetDir, Meter, sha256File, sizeOf, throwIfAborted, type Progress } from './util';
import { matchesOnDisk } from './installer';

export interface FolderCopyOptions {
  srcDir: string;
  /** `<...>/media/packs`: the pack lands in `<installRoot>/<public|local>`. */
  installRoot: string;
  buildFlavor: Flavor;
  signal?: AbortSignal;
  onProgress?: (p: Progress) => void;
  now?: () => number;
  /** Called once the folder is recognised, before any file is copied. */
  onPack?: (pack: Flavor) => void;
}

export interface FolderCopyResult { pack: Flavor; version: string; files: number; targetDir: string; reusedFiles: number }

const MAX_FILES = 50_000;
const SKIP_NAMES = new Set([PACK_META, PACK_LIST, 'thumbs.db', 'desktop.ini']);
const isDir = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const refuse = (m: string): DistError => new DistError(m, 'blocked');
const readJson = (p: string): unknown => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return undefined; } };

function packRoot(src: string, buildFlavor: Flavor): string | null {
  const flavors: Flavor[] = buildFlavor === 'public' ? ['public'] : ['local', 'public'];
  const cands = [src, ...flavors.flatMap((f) => packDirNames(f).flatMap((d) => [path.join(src, 'media', 'packs', d), path.join(src, 'packs', d)]))];
  return cands.find((c) => isFile(path.join(c, 'pack-manifest.json')) || isFile(path.join(c, 'manifest.json'))) ?? null;
}

function walk(root: string, dir: string, out: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    const rel = path.relative(root, path.join(dir, e.name)).replace(/\\/g, '/');
    if (e.isDirectory()) { if (e.name !== DOWNLOAD_DIR) walk(root, path.join(dir, e.name), out); continue; }
    if (!e.isFile() || SKIP_NAMES.has(e.name.toLowerCase()) || /\.tmp-\d+$/.test(e.name)) continue;
    if (!isSafePackPath(rel)) throw new DistError(`The folder has a file name that cannot be used in a pack: ${rel}`, 'invalid');
    out.push(rel);
    if (out.length > MAX_FILES) throw new DistError('The folder has too many files to be a pack', 'invalid');
  }
}

/** Copies are not resumable, so a failed or cancelled copy removes its temporary files. */
export async function copyPackFromFolder(o: FolderCopyOptions): Promise<FolderCopyResult> {
  const hold: { dl: string | null } = { dl: null };
  try { return await run(o, hold); } catch (e) {
    if (hold.dl) { try { fs.rmSync(hold.dl, { recursive: true, force: true }); } catch { /* best effort */ } }
    throw e;
  }
}

async function run(o: FolderCopyOptions, hold: { dl: string | null }): Promise<FolderCopyResult> {
  const { buildFlavor, signal } = o;
  if (buildFlavor === 'public' && looksLikeLocalPackPath(o.srcDir)) throw refuse('A public build only accepts a public pack');
  if (!isDir(o.srcDir)) throw new DistError('That folder cannot be read', 'invalid');
  const root = packRoot(o.srcDir, buildFlavor);
  if (!root) throw new DistError('No pack found in that folder. It needs a manifest.json (or a pack-manifest.json)', 'invalid');
  if (buildFlavor === 'public' && looksLikeLocalPackPath(root)) throw refuse('A public build only accepts a public pack');

  // What pack is it, and what files should it have?
  let manifest: PackReleaseManifest | null = null;
  let pack: Flavor;
  const listRaw = isFile(path.join(root, 'pack-manifest.json')) ? readJson(path.join(root, 'pack-manifest.json')) : undefined;
  if (listRaw !== undefined) {
    const named = normalizeFlavor((listRaw as { pack?: unknown } | null)?.pack);
    if (!named) throw new DistError('pack-manifest.json does not say which pack it is', 'invalid');
    manifest = parsePackManifest(listRaw, named, buildFlavor); // refuses a local-media list in a public build
    pack = named;
  } else {
    const raw = readJson(path.join(root, 'manifest.json')) as { flavor?: unknown } | undefined;
    const f = normalizeFlavor(raw?.flavor);
    if (!f) throw new DistError('manifest.json in that folder is not a media pack manifest', 'invalid');
    if (buildFlavor === 'public' && f !== 'public') throw refuse('A public build only accepts a public pack');
    pack = f;
  }
  if (buildFlavor === 'public' && pack !== 'public') throw refuse('A public build only accepts a public pack');

  o.onPack?.(pack);
  const targetDir = packTargetDir(o.installRoot, pack);
  const rootAbs = path.resolve(root).toLowerCase();
  const targetAbs = path.resolve(targetDir).toLowerCase();
  if (rootAbs === targetAbs || rootAbs.startsWith(targetAbs + path.sep)) throw new DistError('That folder is the pack that is already installed', 'invalid');
  const dl = path.join(targetDir, DOWNLOAD_DIR);
  try { fs.mkdirSync(dl, { recursive: true }); } catch (e) { throw new DistError(`The pack folder is not writable (${(e as NodeJS.ErrnoException).code ?? 'error'})`, 'invalid'); }
  hold.dl = dl;

  // File list: from pack-manifest.json, or everything in the folder.
  const entries: { path: string; size: number; sha256: string | null; parts: PackReleaseFile['parts'] | null }[] = [];
  if (manifest) for (const f of manifest.files) entries.push({ path: f.path, size: f.size, sha256: f.sha256, parts: f.parts });
  else {
    const rels: string[] = [];
    walk(root, root, rels);
    if (!rels.includes('manifest.json')) throw new DistError('manifest.json is missing', 'invalid');
    for (const rel of rels) entries.push({ path: rel, size: sizeOf(path.join(root, rel)), sha256: null, parts: null });
  }
  const meter = new Meter(entries.reduce((n, e) => n + e.size, 0), o.onProgress, o.now);
  meter.emit(true);

  const staged: StagedFile[] = [];
  const outFiles: PackReleaseFile[] = [];
  let reused = 0;
  let n = 0;
  for (const e of entries) {
    throwIfAborted(signal);
    meter.setFile(e.path);
    if (e.sha256 && (await matchesOnDisk(targetDir, { path: e.path, size: e.size, sha256: e.sha256 }, signal))) {
      staged.push({ path: e.path, staged: null }); meter.add(e.size); reused++;
      outFiles.push({ path: e.path, size: e.size, sha256: e.sha256, parts: e.parts ?? [] });
      continue;
    }
    const dest = path.join(dl, `${n++}.copy`);
    const onBytes = (b: number): void => { meter.add(b); meter.net(b); };
    const bad = (why: string): DistError => { fs.rmSync(dest, { force: true }); return new DistError(`${e.path} ${why}. Nothing was installed`, 'invalid'); };
    let sum: string;
    const flat = e.parts !== null && e.parts.every((p) => isFile(path.join(root, p.asset)));
    if (flat && e.parts) {
      const whole = createHash('sha256');
      let first = true;
      for (const p of e.parts) {
        const h = await copyHashed(path.join(root, p.asset), dest, { append: !first, hash: whole, onBytes, ...(signal ? { signal } : {}) });
        first = false;
        if (h !== p.sha256) throw bad(`(${p.asset}) does not match its checksum in pack-manifest.json`);
      }
      sum = whole.digest('hex');
    } else {
      const src = path.join(root, e.path);
      if (!isFile(src)) throw new DistError(`${e.path} is missing from the folder`, 'invalid');
      sum = await copyHashed(src, dest, { onBytes, ...(signal ? { signal } : {}) });
    }
    if (e.sha256 && sum !== e.sha256) throw bad('does not match its checksum in pack-manifest.json');
    const size = sizeOf(dest);
    if (size !== e.size && e.sha256) throw bad('has the wrong size');
    // The copy itself is hashed again and must equal what was read from the source.
    if ((await sha256File(dest, signal ? { signal } : {})) !== sum) throw bad('was damaged while copying');
    staged.push({ path: e.path, staged: dest });
    outFiles.push({ path: e.path, size, sha256: sum, parts: e.parts ?? [{ asset: e.path.replace(/\//g, '__'), size, sha256: sum }] });
  }

  const list: PackReleaseManifest = manifest ?? {
    schema: 1, pack, version: folderVersion(root), created: new Date().toISOString(),
    totalBytes: outFiles.reduce((a, f) => a + f.size, 0), files: outFiles,
  };
  const { removed } = finalizePack({ targetDir, buildFlavor, manifest: list, files: staged, source: 'folder' });
  void removed;
  meter.setFile(undefined);
  return { pack, version: list.version, files: list.files.length, targetDir, reusedFiles: reused };
}

function folderVersion(root: string): string {
  const raw = readJson(path.join(root, 'manifest.json')) as { generated?: unknown } | undefined;
  const g = typeof raw?.generated === 'string' ? raw.generated : '';
  const day = /^\d{4}-\d{2}-\d{2}/.exec(g)?.[0];
  return day ?? 'folder';
}
