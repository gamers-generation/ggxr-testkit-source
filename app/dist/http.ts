// SPDX-License-Identifier: GPL-3.0-only
// Small Node http/https client for pack downloads. Deliberately NOT Electron `net`: the default session cancels every
// non-local request (hardenSession) and that must stay true. No cookies, no auth headers, no proxy credentials.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { MAX_REDIRECTS } from './allowlist';

export type DistErrorKind = 'blocked' | 'http' | 'network' | 'timeout' | 'aborted' | 'invalid';

export class DistError extends Error {
  constructor(message: string, readonly kind: DistErrorKind, readonly status?: number) {
    super(message);
    this.name = 'DistError';
  }
}

export const isAbort = (e: unknown): boolean => e instanceof DistError && e.kind === 'aborted';

export interface HttpOptions {
  /** Called for the first URL and for every redirect target. */
  allow: (url: string) => boolean;
  userAgent: string;
  /** No data for this long = the request fails (default 30 s). */
  idleTimeoutMs?: number;
}

export interface DownloadOptions {
  /** Called with the number of new bytes after each chunk written. */
  onBytes?: (n: number) => void;
  signal?: AbortSignal;
  /** Size the finished file must have. Used to decide a 416 reply means "already complete". */
  expectedSize?: number;
}

export interface HttpClient {
  getJson(url: string, opts?: { signal?: AbortSignal }): Promise<unknown>;
  /** Download to `dest`, resuming from its current size. Resolves with the final size of the file. */
  download(url: string, dest: string, opts?: DownloadOptions): Promise<{ size: number }>;
}

const JSON_LIMIT = 8 * 1024 * 1024;

export function createHttp(o: HttpOptions): HttpClient {
  const idle = o.idleTimeoutMs ?? 30_000;

  function open(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<{ res: http.IncomingMessage; url: string }> {
    return new Promise((resolve, reject) => {
      let hops = 0;
      let current: http.ClientRequest | null = null;
      let done = false;
      const fail = (e: DistError): void => { if (done) return; done = true; signal?.removeEventListener('abort', onAbort); current?.destroy(); reject(e); };
      const onAbort = (): void => fail(new DistError('Cancelled', 'aborted'));
      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener('abort', onAbort, { once: true });

      const go = (target: string): void => {
        if (!o.allow(target)) { fail(new DistError(`Blocked ${hostOf(target)}: the app only downloads from GitHub`, 'blocked')); return; }
        let u: URL;
        try { u = new URL(target); } catch { fail(new DistError('Invalid download address', 'invalid')); return; }
        const lib = u.protocol === 'https:' ? https : http;
        const req = lib.request(u, {
          method: 'GET',
          headers: { 'User-Agent': o.userAgent, 'Accept-Encoding': 'identity', ...headers },
          agent: false,
        }, (res) => {
          if (done) { res.destroy(); return; }
          const st = res.statusCode ?? 0;
          if ([301, 302, 303, 307, 308].includes(st)) {
            res.resume();
            const loc = res.headers.location;
            if (!loc) { fail(new DistError('The server sent a redirect with no address', 'http', st)); return; }
            if (++hops > MAX_REDIRECTS) { fail(new DistError('Too many redirects', 'blocked')); return; }
            let next: string;
            try { next = new URL(loc, u).href; } catch { fail(new DistError('The server sent a bad redirect', 'invalid')); return; }
            go(next);
            return;
          }
          done = true;
          signal?.removeEventListener('abort', onAbort);
          resolve({ res, url: target });
        });
        current = req;
        req.setTimeout(idle, () => req.destroy(new DistError('The server stopped responding', 'timeout')));
        req.on('error', (e) => fail(e instanceof DistError ? e : new DistError(`Could not reach the server (${(e as NodeJS.ErrnoException).code ?? e.message})`, 'network')));
        req.end();
      };
      go(url);
    });
  }

  async function getJson(url: string, opts: { signal?: AbortSignal } = {}): Promise<unknown> {
    const { res } = await open(url, { Accept: 'application/vnd.github+json' }, opts.signal);
    if ((res.statusCode ?? 0) !== 200) {
      res.resume();
      throw new DistError(statusText(res.statusCode ?? 0), 'http', res.statusCode);
    }
    const chunks: Buffer[] = [];
    let n = 0;
    try {
      for await (const c of res as AsyncIterable<Buffer>) {
        n += c.length;
        if (n > JSON_LIMIT) { res.destroy(); throw new DistError('The server reply is too large', 'invalid'); }
        chunks.push(c);
      }
    } catch (e) {
      if (e instanceof DistError) throw e;
      throw new DistError(`Could not reach the server (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})`, 'network');
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new DistError('The server reply is not valid JSON', 'invalid'); }
  }

  async function download(url: string, dest: string, opts: DownloadOptions = {}): Promise<{ size: number }> {
    let have = 0;
    try { have = fs.statSync(dest).size; } catch { have = 0; }
    const headers: Record<string, string> = have > 0 ? { Range: `bytes=${have}-` } : {};
    const { res } = await open(url, headers, opts.signal);
    const st = res.statusCode ?? 0;
    let append = false;
    if (st === 206) {
      const m = /^bytes (\d+)-/.exec(String(res.headers['content-range'] ?? ''));
      if (!m || Number(m[1]) !== have) { res.resume(); throw new DistError('The server resumed from the wrong position', 'http', st); }
      append = true;
    } else if (st === 200) {
      append = false; // the server ignored the range: start over
    } else if (st === 416) {
      res.resume();
      if (opts.expectedSize !== undefined && have === opts.expectedSize) return { size: have };
      try { fs.rmSync(dest, { force: true }); } catch { /* retried by the caller */ }
      throw new DistError('The server could not resume this download, so it starts again', 'http', st);
    } else {
      res.resume();
      throw new DistError(statusText(st), 'http', st);
    }
    const ws = fs.createWriteStream(dest, { flags: append ? 'a' : 'w' });
    const closed = new Promise<void>((r) => ws.once('close', () => r()));
    const tap = new Transform({ transform(chunk: Buffer, _enc, cb) { opts.onBytes?.(chunk.length); cb(null, chunk); } });
    const onAbort = (): void => { res.destroy(new DistError('Cancelled', 'aborted')); };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    res.setTimeout(idle, () => res.destroy(new DistError('The server stopped sending data', 'timeout')));
    try {
      await pipeline(res, tap, ws);
    } catch (e) {
      await closed;
      if (opts.signal?.aborted) throw new DistError('Cancelled', 'aborted');
      if (e instanceof DistError) throw e;
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOSPC') throw new DistError('The disk is full', 'invalid');
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw new DistError('The pack folder is not writable', 'invalid');
      throw new DistError(`The connection dropped (${code ?? (e as Error).message})`, 'network');
    } finally {
      opts.signal?.removeEventListener('abort', onAbort);
    }
    await closed;
    return { size: fs.statSync(dest).size };
  }

  return { getJson, download };
}

function hostOf(u: string): string { try { return new URL(u).host; } catch { return 'that address'; } }

function statusText(st: number): string {
  if (st === 404) return 'Not found on the server (404)';
  if (st === 403 || st === 429) return `The server refused the request (${st}). Try again later`;
  if (st >= 500) return `The server had a problem (${st})`;
  return `Unexpected server reply (${st})`;
}

/** Network and server problems that are worth another try with resume. */
export function isRetryable(e: unknown): boolean {
  if (!(e instanceof DistError)) return false;
  if (e.kind === 'network' || e.kind === 'timeout') return true;
  if (e.kind === 'http') return e.status === undefined || e.status === 416 || e.status === 429 || e.status >= 500;
  return false;
}
