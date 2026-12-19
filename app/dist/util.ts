// SPDX-License-Identifier: GPL-3.0-only
// Shared helpers for the pack installer, verifier and folder copy. Streams only: pack files can be several GB.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DistError } from './http';

export interface Progress { doneBytes: number; totalBytes: number; bytesPerSec: number; file?: string }

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DistError('Cancelled', 'aborted');
}

export function sizeOf(file: string): number {
  try { const s = fs.statSync(file); return s.isFile() ? s.size : 0; } catch { return 0; }
}

/**
 * Where a pack lives under the install root: `<root>/<pack>`. The local pack is `local`; an existing legacy `private`
 * folder is kept in use when there is no `local` one, so packs installed before the rename still load.
 */
export function packTargetDir(root: string, pack: 'local' | 'public'): string {
  if (pack === 'local' && !isDirectory(path.join(root, 'local')) && isDirectory(path.join(root, 'private'))) return path.join(root, 'private');
  return path.join(root, pack);
}
const isDirectory = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

export const isFile = (file: string): boolean => { try { return fs.statSync(file).isFile(); } catch { return false; } };

/** Lowercase hex SHA-256 of a file, read as a stream. */
export async function sha256File(file: string, opts: { signal?: AbortSignal; onBytes?: (n: number) => void } = {}): Promise<string> {
  throwIfAborted(opts.signal);
  const h = createHash('sha256');
  const rs = fs.createReadStream(file, { highWaterMark: 1 << 20 });
  const onAbort = (): void => { rs.destroy(new DistError('Cancelled', 'aborted')); };
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    for await (const c of rs as AsyncIterable<Buffer>) { h.update(c); opts.onBytes?.(c.length); }
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
  }
  return h.digest('hex');
}

/** Copy `src` to `dest` (or append to it), hashing the bytes read from `src`. Resolves with the SHA-256 of what was read. */
export async function copyHashed(src: string, dest: string, opts: { append?: boolean; signal?: AbortSignal; onBytes?: (n: number) => void; hash?: ReturnType<typeof createHash> } = {}): Promise<string> {
  throwIfAborted(opts.signal);
  const h = createHash('sha256');
  const rs = fs.createReadStream(src, { highWaterMark: 1 << 20 });
  const ws = fs.createWriteStream(dest, { flags: opts.append ? 'a' : 'w' });
  const closed = new Promise<void>((r) => ws.once('close', () => r()));
  const failed = new Promise<never>((_, rej) => ws.once('error', rej));
  failed.catch(() => { /* surfaced through the loop below */ });
  const onAbort = (): void => { rs.destroy(new DistError('Cancelled', 'aborted')); };
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    for await (const c of rs as AsyncIterable<Buffer>) {
      h.update(c);
      opts.hash?.update(c);
      if (!ws.write(c)) await Promise.race([new Promise<void>((r) => ws.once('drain', () => r())), failed]);
      opts.onBytes?.(c.length);
    }
    ws.end();
    await closed;
  } catch (e) {
    ws.destroy();
    await closed;
    if (e instanceof DistError) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOSPC') throw new DistError('The disk is full', 'invalid');
    throw new DistError(`Could not copy ${path.basename(src)}: ${code ?? (e as Error).message}`, 'invalid');
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
  }
  return h.digest('hex');
}

/** Write a file in one step: temp file, then rename. */
export function atomicWrite(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** Remove empty folders from `dir` upwards, stopping at `stop` (never removed). */
export function pruneEmptyDirs(dir: string, stop: string): void {
  const root = path.resolve(stop);
  let cur = path.resolve(dir);
  while (cur.startsWith(root + path.sep)) {
    try { fs.rmdirSync(cur); } catch { return; }
    cur = path.dirname(cur);
  }
}

/** Progress with a moving-average speed, throttled to about 4 events per second. */
export class Meter {
  done = 0;
  file: string | undefined;
  private samples: { t: number; n: number }[] = [];
  private lastEmit = 0;
  constructor(
    readonly total: number,
    private cb: ((p: Progress) => void) | undefined,
    private now: () => number = Date.now,
    private intervalMs = 250,
  ) {}

  /** Change the amount counted as done (negative to take bytes back after a bad part). */
  add(n: number): void { this.done = Math.max(0, this.done + n); this.emit(); }
  /** Bytes that crossed the network just now (feeds the speed figure). */
  net(n: number): void { this.samples.push({ t: this.now(), n }); this.emit(); }
  setFile(f: string | undefined): void { this.file = f; this.emit(true); }

  speed(): number {
    const t = this.now();
    this.samples = this.samples.filter((s) => t - s.t <= 3000);
    if (this.samples.length === 0) return 0;
    const span = Math.max(500, t - this.samples[0].t);
    return Math.round(this.samples.reduce((a, s) => a + s.n, 0) / (span / 1000));
  }

  snapshot(): Progress {
    return { doneBytes: Math.min(this.done, this.total), totalBytes: this.total, bytesPerSec: this.speed(), ...(this.file ? { file: this.file } : {}) };
  }

  emit(force = false): void {
    if (!this.cb) return;
    const t = this.now();
    if (!force && t - this.lastEmit < this.intervalMs) return;
    this.lastEmit = t;
    this.cb(this.snapshot());
  }
}
