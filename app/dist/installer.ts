// SPDX-License-Identifier: GPL-3.0-only
// Install or update a pack from a release: per part download with resume, SHA-256 per part and per file, then move into place.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Flavor, PackReleaseFile } from '../../core/types';
import { DOWNLOAD_DIR, finalizePack, type StagedFile } from './finalize';
import { DistError, isAbort, isRetryable, type HttpClient } from './http';
import type { PackRelease } from './releases';
import { Meter, isFile, sha256File, sizeOf, throwIfAborted, type Progress } from './util';

export interface InstallOptions {
  http: HttpClient;
  release: PackRelease;
  buildFlavor: Flavor;
  targetDir: string;
  signal?: AbortSignal;
  onProgress?: (p: Progress) => void;
  /** Wait between retries. Tests pass an instant one. */
  delay?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Free bytes on the target volume (null = unknown). */
  freeBytes?: (dir: string) => number | null;
  /** A part whose checksum fails is fetched again at most this many times (default 2). */
  maxHashRetries?: number;
  /** Connection problems are resumed at most this many times per part (default 6). */
  maxNetRetries?: number;
}

export interface InstallResult {
  version: string;
  files: number;
  reusedFiles: number;
  downloadedBytes: number;
  removed: string[];
}

const defaultDelay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const fmt = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${Math.round(n / 1e6)} MB`);

/** True when the file in the pack folder already is this exact file. */
export async function matchesOnDisk(dir: string, f: Pick<PackReleaseFile, 'path' | 'size' | 'sha256'>, signal?: AbortSignal): Promise<boolean> {
  const p = path.join(dir, f.path);
  if (sizeOf(p) !== f.size || !isFile(p)) return false;
  return (await sha256File(p, signal ? { signal } : {})) === f.sha256;
}

export async function installPack(o: InstallOptions): Promise<InstallResult> {
  const { release, targetDir, signal } = o;
  const manifest = release.manifest;
  const delay = o.delay ?? defaultDelay;
  const maxHash = o.maxHashRetries ?? 2;
  const maxNet = o.maxNetRetries ?? 6;
  if (o.buildFlavor === 'public' && manifest.pack !== 'public') throw new DistError('A public build does not accept a local-media pack', 'blocked');

  const dl = path.join(targetDir, DOWNLOAD_DIR);
  try { fs.mkdirSync(dl, { recursive: true }); } catch (e) { throw new DistError(`The pack folder is not writable (${(e as NodeJS.ErrnoException).code ?? 'error'})`, 'invalid'); }
  const meter = new Meter(manifest.totalBytes, o.onProgress, o.now);
  meter.emit(true);

  // 1. What is already in place with the right checksum is kept (that is how an update reuses unchanged files).
  const staged: StagedFile[] = [];
  const need: PackReleaseFile[] = [];
  let reused = 0;
  for (const f of manifest.files) {
    throwIfAborted(signal);
    meter.setFile(f.path);
    if (await matchesOnDisk(targetDir, f, signal)) { staged.push({ path: f.path, staged: null }); meter.add(f.size); reused++; } else need.push(f);
  }

  // 2. Enough room? Resumed partials already count.
  if (o.freeBytes) {
    const free = o.freeBytes(targetDir);
    let want = 0;
    let biggestJoin = 0;
    for (const f of need) {
      for (const p of f.parts) want += Math.max(0, p.size - sizeOf(path.join(dl, `${p.asset}.partial`)));
      if (f.parts.length > 1) biggestJoin = Math.max(biggestJoin, f.size);
    }
    want += biggestJoin + 64 * 1024 * 1024;
    if (free !== null && free < want) throw new DistError(`Not enough free space: ${fmt(want)} needed, ${fmt(free)} available`, 'invalid');
  }

  // 3. Download, verify, join.
  let downloaded = 0;
  for (const f of need) {
    throwIfAborted(signal);
    meter.setFile(f.path);
    const partPaths: string[] = [];
    for (const part of f.parts) {
      const url = release.urls.get(part.asset);
      if (!url) throw new DistError(`The release has no download for ${part.asset}`, 'invalid');
      partPaths.push(await fetchPart(part, url));
    }
    let finalPath = partPaths[0];
    if (f.parts.length > 1) finalPath = await joinParts(f, partPaths);
    // One part: its checksum is the file checksum (checked when the manifest was read). Many parts: checked in joinParts.
    staged.push({ path: f.path, staged: finalPath });
  }

  async function fetchPart(part: PackReleaseFile['parts'][number], url: string): Promise<string> {
    const partial = path.join(dl, `${part.asset}.partial`);
    let hashFails = 0;
    let netFails = 0;
    let counted = 0;
    const settle = (): void => { const actual = sizeOf(partial); if (actual !== counted) { meter.add(actual - counted); counted = actual; } };
    settle();
    for (;;) {
      throwIfAborted(signal);
      let have = sizeOf(partial);
      if (have > part.size) { fs.rmSync(partial, { force: true }); settle(); have = 0; }
      if (have < part.size) {
        try {
          await o.http.download(url, partial, {
            ...(signal ? { signal } : {}),
            expectedSize: part.size,
            onBytes: (n) => { counted += n; downloaded += n; meter.add(n); meter.net(n); },
          });
        } catch (e) {
          settle();
          if (isAbort(e) || signal?.aborted) throw new DistError('Cancelled', 'aborted');
          if (isRetryable(e) && ++netFails <= maxNet) { await delay(Math.min(5000, 400 * netFails)); continue; }
          throw e instanceof DistError ? new DistError(`${e.message} (while downloading ${part.asset})`, e.kind, e.status) : e;
        }
        settle();
      }
      const size = sizeOf(partial);
      if (size < part.size) {
        if (++netFails <= maxNet) { await delay(Math.min(5000, 400 * netFails)); continue; }
        throw new DistError(`The download of ${part.asset} ended early`, 'network');
      }
      const ok = size === part.size && (await sha256File(partial, signal ? { signal } : {})) === part.sha256;
      if (ok) return partial;
      fs.rmSync(partial, { force: true });
      settle();
      if (++hashFails > maxHash) {
        throw new DistError(`${part.asset} failed its checksum ${hashFails} times and was not installed. Try again later`, 'invalid');
      }
    }
  }

  async function joinParts(f: PackReleaseFile, parts: string[]): Promise<string> {
    const joined = path.join(dl, `${f.parts[0].asset}.joined`);
    const h = createHash('sha256');
    const ws = fs.createWriteStream(joined, { flags: 'w' });
    const closed = new Promise<void>((r) => ws.once('close', () => r()));
    let werr: Error | null = null;
    ws.on('error', (e) => { werr = e; });
    try {
      for (const p of parts) {
        throwIfAborted(signal);
        for await (const c of fs.createReadStream(p, { highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>) {
          if (werr) throw werr;
          h.update(c);
          if (!ws.write(c)) await new Promise<void>((r) => ws.once('drain', () => r()).once('error', () => r()));
        }
        fs.rmSync(p, { force: true });
      }
      if (werr) throw werr;
      ws.end();
      await closed;
    } catch (e) {
      ws.destroy();
      await closed;
      if (e instanceof DistError) throw e;
      const code = (e as NodeJS.ErrnoException).code;
      throw new DistError(code === 'ENOSPC' ? 'The disk is full' : `Could not join the parts of ${f.path} (${code ?? 'error'})`, 'invalid');
    }
    if (h.digest('hex') !== f.sha256) {
      fs.rmSync(joined, { force: true });
      throw new DistError(`${f.path} failed its checksum after its parts were joined. Install again`, 'invalid');
    }
    return joined;
  }

  // 4. Move into place, manifest.json last.
  meter.setFile(undefined);
  const { removed } = finalizePack({ targetDir, buildFlavor: o.buildFlavor, manifest, files: staged, source: 'download' });
  meter.emit(true);
  return { version: manifest.version, files: manifest.files.length, reusedFiles: reused, downloadedBytes: downloaded, removed };
}
