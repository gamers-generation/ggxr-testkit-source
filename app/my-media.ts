// SPDX-License-Identifier: GPL-3.0-only
// The "My media" folder on Windows: <app data>\my-media (data\my-media next to the exe for the zip and Lite builds),
// with video\ and music\. Creating it, copying files in (limits, free space, temp name, cancel), removing, and probing
// the user's files. No electron import, so it is unit-testable.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { extensionOf, MY_MEDIA, MY_MEDIA_SUBDIRS, OWN_EXTENSIONS, readmeText, refuseReason, titleOf, WINDOWS_LIMITS, type AddResult, type CopyProgress, type Limits } from '../core/media/mymedia';
import { probeMedia, type Probe } from '../core/media/probe';

/** Temp suffix while copying: not a media extension, so a half-copied file is never listed. */
export const PART_SUFFIX = '.ggxr-part';

export function ensureMyMedia(dir: string, limits: Limits = WINDOWS_LIMITS): void {
  for (const sub of Object.values(MY_MEDIA_SUBDIRS)) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  const readme = path.join(dir, 'README.txt');
  const text = readmeText(dir, limits);
  let old = '';
  try { old = fs.readFileSync(readme, 'utf8'); } catch { /* not written yet */ }
  if (old !== text) fs.writeFileSync(readme, text);
}

function walk(dir: string, visit: (file: string) => void, depth = 0): void {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 4) walk(full, visit, depth + 1); }
    else if (e.isFile()) visit(full);
  }
}

/** Remove copies left behind by a crash. */
export function cleanParts(dir: string): void {
  walk(dir, (f) => { if (f.endsWith(PART_SUFFIX)) fs.rmSync(f, { force: true }); });
}

/** Bytes of the media files in My media (what counts against the total limit). */
export function usedBytes(dir: string): number {
  let n = 0;
  walk(dir, (f) => { if (OWN_EXTENSIONS[extensionOf(f)]) { try { n += fs.statSync(f).size; } catch { /* gone */ } } });
  return n;
}

export function freeBytes(dir: string): number {
  try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return Number.MAX_SAFE_INTEGER; } // unknown: the copy itself fails when full
}

export const isInsideDir = (root: string, file: string): boolean => {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** `name`, or "name (2)" etc. when taken. */
export function uniqueName(dir: string, name: string): string {
  const ext = path.extname(name);
  let out = name;
  for (let i = 2; fs.existsSync(path.join(dir, out)); i++) out = `${titleOf(name)} (${i})${ext}`;
  return out;
}

export interface CopyOptions {
  limits?: Limits;
  signal?: AbortSignal;
  onProgress?(p: CopyProgress): void;
  /** Test seam. */
  free?(dir: string): number;
}

export async function addToMyMedia(dir: string, sources: readonly string[], opts: CopyOptions = {}): Promise<AddResult> {
  const limits = opts.limits ?? WINDOWS_LIMITS;
  const out: AddResult = { added: [], errors: [], cancelled: false };
  ensureMyMedia(dir, limits);
  for (const [index, src] of sources.entries()) {
    if (opts.signal?.aborted) { out.cancelled = true; break; }
    const name = path.basename(src);
    if (isInsideDir(dir, src)) { out.errors.push(`${name} is already in ${MY_MEDIA}.`); continue; }
    let bytes: number;
    try { const st = fs.statSync(src); if (!st.isFile()) throw new Error(); bytes = st.size; } catch { out.errors.push(`${name}: could not read the file.`); continue; }
    const refused = refuseReason(name, bytes, usedBytes(dir), (opts.free ?? freeBytes)(dir), limits);
    if (refused) { out.errors.push(refused); continue; }
    const sub = path.join(dir, MY_MEDIA_SUBDIRS[OWN_EXTENSIONS[extensionOf(name)].kind === 'video' ? 'video' : 'audio']);
    const temp = path.join(sub, `${uniqueName(sub, name)}${PART_SUFFIX}`);
    let done = 0;
    let shown = 0;
    const count = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        done += chunk.length;
        // The source can grow while it is read (a download still running).
        if (done > limits.perFile) { cb(new Error('the file grew past the limit while it was copied')); return; }
        if (done === bytes || Date.now() - shown > 100) { shown = Date.now(); opts.onProgress?.({ name, done, total: bytes, index, count: sources.length }); }
        cb(null, chunk);
      },
    });
    try {
      await pipeline(fs.createReadStream(src), count, fs.createWriteStream(temp, { flags: 'wx' }), { signal: opts.signal });
      const final = uniqueName(sub, name);
      fs.renameSync(temp, path.join(sub, final));
      out.added.push(final);
    } catch (err) {
      fs.rmSync(temp, { force: true });
      if (opts.signal?.aborted) { out.cancelled = true; break; }
      out.errors.push(`${name}: ${(err as Error).message}`);
    }
  }
  return out;
}

/** Delete a file from My media. Refuses anything that does not really live inside it. */
export function deleteFromMyMedia(dir: string, file: string): boolean {
  try {
    if (!isInsideDir(fs.realpathSync(dir), fs.realpathSync(file))) return false;
    fs.rmSync(file);
    return true;
  } catch { return false; }
}

/** Header probe of files on disk, cached by path, size and time. */
export class ProbeCache {
  private readonly cache = new Map<string, Probe>();
  private key(file: string, bytes: number, mtimeMs: number): string { return `${file}|${bytes}|${mtimeMs}`; }
  get = (file: string, bytes: number, mtimeMs: number): Probe | undefined => this.cache.get(this.key(file, bytes, mtimeMs));

  /** Probe the files not seen yet. True when something new was read. */
  async fill(files: readonly { file: string; bytes: number; mtimeMs: number }[]): Promise<boolean> {
    let added = false;
    for (const f of files) {
      const key = this.key(f.file, f.bytes, f.mtimeMs);
      if (this.cache.has(key)) continue;
      this.cache.set(key, await probeFile(f.file, f.bytes));
      added = true;
    }
    return added;
  }
}

export async function probeFile(file: string, size: number): Promise<Probe> {
  let h: fs.promises.FileHandle | undefined;
  try {
    h = await fs.promises.open(file, 'r');
    const handle = h;
    return await probeMedia(async (offset, length) => {
      const buf = new Uint8Array(Math.max(0, Math.min(length, size - offset)));
      const { bytesRead } = await handle.read(buf, 0, buf.length, offset);
      return buf.subarray(0, bytesRead);
    }, size);
  } catch {
    return { container: 'unknown', hdr: 'unknown' };
  } finally {
    await h?.close().catch(() => undefined);
  }
}
