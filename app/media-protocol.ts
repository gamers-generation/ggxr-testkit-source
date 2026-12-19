// SPDX-License-Identifier: GPL-3.0-only
// ggxr-media:// protocol logic: URL -> file resolver (path-traversal safe), Range parsing, Content-Type, and a
// Response builder with 200/206/416 + streaming. No electron import, so it is unit-testable in node.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

export const MEDIA_SCHEME = 'ggxr-media';

export interface MediaRoots {
  /** Loaded pack folders by name: ggxr-media://local/<rel> and ggxr-media://public/<rel> (the legacy host `private` is read as `local`). */
  packs: ReadonlyMap<string, string>;
  /** "Own media" folders by hash (ggxr-media://own/<hash>/<rel>). */
  own: ReadonlyMap<string, string>;
}

const encodePath = (rel: string): string => rel.split(/[\\/]+/).filter(Boolean).map(encodeURIComponent).join('/');
export type PackName = 'local' | 'public';
export const PACK_NAMES: readonly PackName[] = ['local', 'public'];
export const packUrl = (pack: PackName, rel: string): string => `${MEDIA_SCHEME}://${pack}/${encodePath(rel)}`;
export const ownUrl = (hash: string, rel: string): string => `${MEDIA_SCHEME}://own/${encodeURIComponent(hash)}/${encodePath(rel)}`;

function inside(root: string, full: string): boolean {
  const rel = path.relative(root, full);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Resolve a ggxr-media:// URL to an absolute file inside an allowed root, or null.
 * Rejects `..`, empty/dot segments, backslashes, drive colons, NUL, unknown hosts, and (with `realpath`) symlinks that
 * leave the root.
 */
export function resolveMediaUrl(url: string, roots: MediaRoots, realpath?: (p: string) => string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== `${MEDIA_SCHEME}:`) return null;
  let segs: string[];
  try { segs = u.pathname.split('/').slice(1).map((s) => decodeURIComponent(s)); } catch { return null; }
  if (segs.length === 0) return null;
  for (const s of segs) {
    if (s === '' || s === '.' || s === '..' || /[\\:\0]/.test(s)) return null;
  }
  let root: string | null | undefined;
  let rest = segs;
  if ((PACK_NAMES as readonly string[]).includes(u.hostname)) root = roots.packs.get(u.hostname);
  else if (u.hostname === 'private') root = roots.packs.get('local'); // legacy host name
  else if (u.hostname === 'own') { root = roots.own.get(segs[0]); rest = segs.slice(1); }
  else return null;
  if (!root || rest.length === 0) return null;
  const full = path.resolve(root, ...rest);
  if (!inside(path.resolve(root), full)) return null;
  if (realpath) {
    try {
      const rr = realpath(path.resolve(root));
      const rf = realpath(full);
      if (!inside(rr, rf)) return null;
    } catch { return null; }
  }
  return full;
}

export type ByteRange = { start: number; end: number };

/** Parse a single-range `Range` header. null = no/unsupported range (serve everything), 'invalid' = 416. */
export function parseRange(header: string | null | undefined, size: number): ByteRange | 'invalid' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null; // multi-range or garbage: ignore, serve the whole file
  if (size <= 0) return 'invalid';
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return 'invalid';
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || end < start) return 'invalid';
  return { start, end };
}

const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.webm': 'video/webm',
  '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.opus': 'audio/ogg', '.ogg': 'audio/ogg', '.aac': 'audio/aac',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif',
  '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
};
export function contentTypeFor(file: string): string {
  return TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

const BASE_HEADERS = {
  'Accept-Ranges': 'bytes',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

/** Serve one request. GET and HEAD only; honours Range (206 / 416). */
export async function handleMediaRequest(request: Request, roots: MediaRoots): Promise<Response> {
  const text = (status: number, msg: string): Response => new Response(msg, { status, headers: { ...BASE_HEADERS, 'Content-Type': 'text/plain' } });
  if (request.method !== 'GET' && request.method !== 'HEAD') return text(405, 'method not allowed');
  const file = resolveMediaUrl(request.url, roots);
  if (!file) return text(403, 'forbidden');
  let st: fs.Stats;
  try { st = await fs.promises.stat(file); } catch { return text(404, 'not found'); }
  // Symlinks / junctions must not lead out of the root.
  if (!resolveMediaUrl(request.url, roots, (p) => fs.realpathSync(p))) return text(403, 'forbidden');
  if (!st.isFile()) return text(404, 'not found');
  const size = st.size;
  const type = contentTypeFor(file);
  const range = parseRange(request.headers.get('range'), size);
  if (range === 'invalid') return new Response(null, { status: 416, headers: { ...BASE_HEADERS, 'Content-Range': `bytes */${size}` } });
  const head = request.method === 'HEAD';
  if (range) {
    const len = range.end - range.start + 1;
    const headers = { ...BASE_HEADERS, 'Content-Type': type, 'Content-Length': String(len), 'Content-Range': `bytes ${range.start}-${range.end}/${size}` };
    if (head) return new Response(null, { status: 206, headers });
    const body = Readable.toWeb(fs.createReadStream(file, { start: range.start, end: range.end })) as ReadableStream;
    return new Response(body, { status: 206, headers });
  }
  const headers = { ...BASE_HEADERS, 'Content-Type': type, 'Content-Length': String(size) };
  if (head || size === 0) return new Response(null, { status: 200, headers });
  return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, { status: 200, headers });
}
