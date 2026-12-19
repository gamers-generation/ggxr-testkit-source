// SPDX-License-Identifier: GPL-3.0-only
// Test helpers for app/dist/*.test.ts: an in-process fake release server (127.0.0.1) and a pack builder. Tests only.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Flavor, PackReleaseManifest } from '../../core/types';
import type { ResolvedDist } from './config';
import { createHttp, type HttpClient } from './http';
import type { PackRelease } from './releases';

export const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export function tmpDir(prefix = 'ggxr-dist-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export interface BuiltPack {
  manifest: PackReleaseManifest;
  /** Asset name -> bytes. */
  assets: Map<string, Buffer>;
  /** Pack path -> bytes (what ends up on disk). */
  files: Map<string, Buffer>;
}

export function mediaManifest(pack: Flavor, files: Record<string, Buffer>, extra: Record<string, unknown> = {}): Buffer {
  const items = Object.entries(files)
    .filter(([p]) => p.startsWith('video/'))
    .map(([p, b], i) => ({
      id: `item-${i}`, title: `Item ${i}`, kind: 'video', purpose: 'test', tags: [], loop: false,
      variants: [{ file: p, codec: 'h264', mime: 'video/mp4', hdr: false, bytes: b.length }],
      licenseId: pack === 'public' ? 'CC0' : 'local',
    }));
  return Buffer.from(JSON.stringify({ version: 1, flavor: pack, generated: '2026-12-01T00:00:00Z', items, ...extra }));
}

/** Build a pack release: files split into parts of at most `partMax` bytes. Pass the file contents, manifest.json is added. */
export function buildPack(pack: Flavor, version: string, content: Record<string, Buffer>, partMax = 1_900_000_000, manifestJson?: Buffer): BuiltPack {
  const files = new Map<string, Buffer>(Object.entries(content));
  files.set('manifest.json', manifestJson ?? mediaManifest(pack, content));
  const assets = new Map<string, Buffer>();
  const out: PackReleaseManifest['files'] = [];
  let total = 0;
  for (const [p, b] of files) {
    const flat = p.replace(/\//g, '__');
    const parts: PackReleaseManifest['files'][number]['parts'] = [];
    const n = Math.max(1, Math.ceil(b.length / partMax));
    for (let i = 0; i < n; i++) {
      const chunk = b.subarray(i * partMax, Math.min(b.length, (i + 1) * partMax));
      const asset = n === 1 ? flat : `${flat}.part${i + 1}`;
      assets.set(asset, Buffer.from(chunk));
      parts.push({ asset, size: chunk.length, sha256: sha256(chunk) });
    }
    out.push({ path: p, size: b.length, sha256: sha256(b), parts });
    total += b.length;
  }
  return { manifest: { schema: 1, pack, version, created: '2026-12-01T00:00:00Z', totalBytes: total, files: out }, assets, files };
}

export const rnd = (n: number): Buffer => randomBytes(n);

export interface ReleaseSpec { tag: string; published?: string; draft?: boolean; pack: BuiltPack; /** Serve a different manifest body than the real one (e.g. claim `local`). */ manifestOverride?: unknown }

export interface Hit { url: string; range: string | undefined; ua: string | undefined; cookie: boolean; auth: boolean }

export class FakeServer {
  readonly hits: Hit[] = [];
  releases: ReleaseSpec[] = [];
  /** First request of these assets is cut after half of the body (once). */
  cutOnce = new Set<string>();
  /** First full-length response of these assets has a flipped byte (once). */
  corruptOnce = new Set<string>();
  alwaysCorrupt = new Set<string>();
  /** Ignore Range headers (always reply 200 with the whole body). */
  ignoreRange = false;
  /** Stall forever after the headers for these assets. */
  stall = new Set<string>();
  /** Redirect hops before the asset (the redirect chain is through /hop/<n>/...). */
  hops = 0;
  /** If set, asset downloads redirect to this absolute URL instead. */
  redirectTo: string | null = null;
  private srv: http.Server;
  private cutDone = new Set<string>();
  private corruptDone = new Set<string>();
  base = '';
  /** Reply of GET /repos/<o>/<r>/releases/latest (null = 404). */
  latest: unknown = null;

  constructor() { this.srv = http.createServer((req, res) => this.handle(req, res)); }

  async start(): Promise<this> {
    await new Promise<void>((r) => this.srv.listen(0, '127.0.0.1', () => r()));
    this.base = `http://127.0.0.1:${(this.srv.address() as AddressInfo).port}`;
    return this;
  }
  async stop(): Promise<void> {
    this.srv.closeAllConnections();
    await new Promise<void>((r) => this.srv.close(() => r()));
  }

  hitsFor(substr: string): Hit[] { return this.hits.filter((h) => h.url.includes(substr)); }

  private find(tag: string, name: string): { spec: ReleaseSpec; data: Buffer } | null {
    const spec = this.releases.find((r) => r.tag === tag);
    if (!spec) return null;
    if (name === 'pack-manifest.json') return { spec, data: Buffer.from(JSON.stringify(spec.manifestOverride ?? spec.pack.manifest)) };
    const data = spec.pack.assets.get(name);
    return data ? { spec, data } : null;
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = req.url ?? '/';
    this.hits.push({ url, range: req.headers.range, ua: req.headers['user-agent'], cookie: !!req.headers.cookie, auth: !!req.headers.authorization });
    if (/^\/repos\/[^/]+\/[^/]+\/releases\/latest$/.test(url)) {
      if (this.latest === null) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(this.latest));
      return;
    }
    if (/^\/repos\/[^/]+\/[^/]+\/releases\/latest$/.test(url)) {
      if (this.latest === null) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(this.latest));
      return;
    }
    const releasesRoute = /^\/repos\/[^/]+\/[^/]+\/releases$/.exec(url);
    if (releasesRoute) {
      const body = this.releases.map((r) => ({
        tag_name: r.tag, name: r.tag, draft: r.draft === true, published_at: r.published ?? '2026-12-01T00:00:00Z', html_url: `${this.base}/release/${r.tag}`,
        assets: [
          { name: 'pack-manifest.json', size: 1, browser_download_url: `${this.base}/dl/${r.tag}/pack-manifest.json` },
          ...[...r.pack.assets].map(([name, b]) => ({ name, size: b.length, browser_download_url: `${this.base}/${this.hops > 0 ? `hop/${this.hops}/` : ''}dl/${r.tag}/${name}` })),
        ],
      }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }
    const hop = /^\/hop\/(\d+)\/(.*)$/.exec(url);
    if (hop) {
      const n = Number(hop[1]);
      res.writeHead(302, { location: n > 1 ? `/hop/${n - 1}/${hop[2]}` : `/${hop[2]}` });
      res.end();
      return;
    }
    const dl = /^\/dl\/([^/]+)\/(.+)$/.exec(url);
    if (!dl) { res.writeHead(404); res.end(); return; }
    const tag = decodeURIComponent(dl[1]);
    const name = decodeURIComponent(dl[2]);
    if (this.redirectTo && name !== 'pack-manifest.json') { res.writeHead(302, { location: this.redirectTo }); res.end(); return; }
    const found = this.find(tag, name);
    if (!found) { res.writeHead(404); res.end(); return; }
    let data = found.data;
    let start = 0;
    const m = !this.ignoreRange && req.headers.range ? /^bytes=(\d+)-/.exec(req.headers.range) : null;
    if (m) start = Number(m[1]);
    if (start >= data.length && data.length > 0) { res.writeHead(416, { 'content-range': `bytes */${data.length}` }); res.end(); return; }
    let body = data.subarray(start);
    if (this.alwaysCorrupt.has(name) || (this.corruptOnce.has(name) && !this.corruptDone.has(name) && start === 0)) {
      this.corruptDone.add(name);
      body = Buffer.from(body);
      if (body.length > 10) body[10] ^= 0xff;
    }
    const headers: http.OutgoingHttpHeaders = { 'content-length': body.length, 'content-type': 'application/octet-stream' };
    if (m) { res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${data.length - 1}/${data.length}` }); } else res.writeHead(200, headers);
    if (this.stall.has(name)) { res.write(body.subarray(0, 1)); return; }
    if (this.cutOnce.has(name) && !this.cutDone.has(name)) {
      this.cutDone.add(name);
      res.write(body.subarray(0, Math.floor(body.length / 2)), () => { setTimeout(() => res.destroy(), 20); });
      return;
    }
    res.end(body);
    data = body;
  }
}

export function testCfg(server: FakeServer, over: Partial<ResolvedDist> = {}): ResolvedDist {
  return { base: server.base, owner: 'ggtest', appRepo: 'ggxr-testkit', packsRepo: 'ggxr-media', apiBase: server.base, configured: true, warnings: [], ...over };
}

/** A client that only talks to the fake server's origin. */
export function testHttp(server: FakeServer, idleTimeoutMs?: number): HttpClient {
  return createHttp({ allow: (u) => u.startsWith(`${server.base}/`), userAgent: 'GGXR-Test-Kit/test', ...(idleTimeoutMs ? { idleTimeoutMs } : {}) });
}

export function releaseOf(pack: BuiltPack, server: FakeServer, tag: string): PackRelease {
  const urls = new Map<string, string>();
  for (const f of pack.manifest.files) for (const p of f.parts) urls.set(p.asset, `${server.base}/dl/${tag}/${p.asset}`);
  return { tag, version: pack.manifest.version, manifest: pack.manifest, urls, totalBytes: pack.manifest.totalBytes };
}

export const instant = (): Promise<void> => Promise.resolve();
