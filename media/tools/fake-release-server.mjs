#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Local stand-in for GitHub releases, for QA only. Loopback only, never talks to the network.
//   node media/tools/fake-release-server.mjs --root <dir> [--port 0] [--owner ggtest] [--log <file.jsonl>]
//        [--cut <asset>:<bytes>] [--corrupt <asset>] [--slow <bytesPerSec>]
// Layout: <root>/<repo>/<tag>/<asset files>, optional <root>/<repo>/<tag>/release.json {name, body, prerelease, published_at}.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOST = '127.0.0.1';

/** Natural compare: numeric runs compare as numbers. */
export function naturalCompare(a, b) {
  const ta = String(a).match(/\d+|\D+/g) ?? [];
  const tb = String(b).match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(ta.length, tb.length); i++) {
    const x = ta[i], y = tb[i];
    if (/^\d/.test(x) && /^\d/.test(y)) {
      const d = Number(x) - Number(y);
      if (d) return d;
    } else if (x !== y) return x < y ? -1 : 1;
  }
  return ta.length - tb.length;
}

/** A single path segment is safe when it can only name an entry directly inside its parent. */
function safeSegment(s) {
  return typeof s === 'string' && s !== '' && s !== '.' && s !== '..' && !/[\\/\0:]/.test(s) && !s.includes('..');
}

function dirs(p) {
  try { return fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; }
}

function parseRange(h, size) {
  if (!h) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null; // ignore anything we do not understand: serve the whole body
  let start, end;
  if (m[1] === '') { const n = Number(m[2]); if (n === 0) return 'bad'; start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || start > end) return 'bad';
  return { start, end };
}

/** opts: { root, port = 0, owner = 'ggtest', log (file path), cut: ['name:bytes'], corrupt: ['name'], slow (bytes/s) } */
export async function startServer(opts = {}) {
  const root = path.resolve(opts.root ?? '.');
  const owner = opts.owner ?? 'ggtest';
  const slow = Number(opts.slow) > 0 ? Number(opts.slow) : 0;
  const cuts = new Map();
  for (const c of [opts.cut ?? []].flat()) {
    const i = String(c).lastIndexOf(':');
    if (i <= 0 || !(Number(String(c).slice(i + 1)) >= 0)) throw new Error(`bad --cut "${c}" (want name:bytes)`);
    cuts.set(String(c).slice(0, i), Number(String(c).slice(i + 1)));
  }
  const corrupts = new Set([opts.corrupt ?? []].flat().map(String));
  const log = [];
  let base = '';

  const record = (e) => {
    log.push(e);
    if (opts.log) { try { fs.appendFileSync(opts.log, JSON.stringify(e) + '\n'); } catch { /* ignore */ } }
  };

  const releasesOf = (repo) => {
    if (!safeSegment(repo) || !dirs(root).includes(repo)) return null;
    const repoDir = path.join(root, repo);
    const tags = dirs(repoDir).sort((a, b) => naturalCompare(b, a));
    return tags.map((tag) => {
      const dir = path.join(repoDir, tag);
      let meta = {};
      try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8')); } catch { /* optional */ }
      const assets = fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name !== 'release.json')
        .map((e) => ({
          name: e.name,
          size: fs.statSync(path.join(dir, e.name)).size,
          browser_download_url: `${base}/${owner}/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(e.name)}`,
          content_type: e.name.endsWith('.json') ? 'application/json' : 'application/octet-stream',
        }));
      return {
        tag_name: tag,
        name: meta.name ?? tag,
        body: meta.body ?? '',
        html_url: `${base}/${owner}/${repo}/releases/tag/${encodeURIComponent(tag)}`,
        prerelease: meta.prerelease === true,
        published_at: meta.published_at ?? fs.statSync(dir).mtime.toISOString(),
        assets,
      };
    });
  };

  const findAsset = (repo, tag, asset) => {
    if (![repo, tag, asset].every(safeSegment)) return null;
    if (!dirs(root).includes(repo) || !dirs(path.join(root, repo)).includes(tag)) return null;
    const dir = path.join(root, repo, tag);
    const ent = fs.readdirSync(dir, { withFileTypes: true }).find((e) => e.isFile() && e.name === asset);
    if (!ent) return null;
    const full = path.resolve(dir, ent.name);
    if (!full.startsWith(root + path.sep)) return null; // belt and braces
    return full;
  };

  const server = http.createServer((req, res) => {
    const t = new Date().toISOString();
    const entry = { t, method: req.method, url: req.url, range: req.headers.range ?? null, status: 0, bytes: 0 };
    let done = false;
    const finish = () => { if (done) return; done = true; entry.status = entry.status || res.statusCode; record(entry); };
    res.on('close', finish);
    const json = (status, obj) => {
      const body = Buffer.from(JSON.stringify(obj));
      res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': body.length });
      entry.status = status;
      if (req.method === 'HEAD') return res.end();
      entry.bytes += body.length;
      res.end(body);
    };
    const notFound = () => json(404, { message: 'Not Found' });
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { message: 'Method Not Allowed' });
      const rawPath = (req.url ?? '/').split('?')[0];
      let segs;
      try { segs = rawPath.split('/').slice(1).map(decodeURIComponent); } catch { return json(400, { message: 'Bad Request' }); }
      if (segs.some((s) => s.includes('\0') || s.includes('..') || s.includes('\\'))) return json(400, { message: 'Bad Request' });
      if (rawPath === '/_log') return json(200, log);

      // GET /repos/:owner/:repo/releases[/latest]
      if (segs[0] === 'repos' && segs.length >= 4 && segs[3] === 'releases') {
        if (segs[1] !== owner) return notFound();
        const list = releasesOf(segs[2]);
        if (!list) return notFound();
        if (segs.length === 4) return json(200, list);
        if (segs.length === 5 && segs[4] === 'latest') {
          const latest = list.find((r) => !r.prerelease);
          return latest ? json(200, latest) : notFound();
        }
        return notFound();
      }
      // GET /:owner/:repo/releases/tag/:tag (tiny html page)
      if (segs.length === 5 && segs[2] === 'releases' && segs[3] === 'tag') {
        if (segs[0] !== owner) return notFound();
        const list = releasesOf(segs[1]);
        const r = list?.find((x) => x.tag_name === segs[4]);
        if (!r) return notFound();
        const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
        const html = Buffer.from(`<!doctype html><title>${esc(r.name)}</title><h1>${esc(r.name)}</h1><pre>${esc(r.body)}</pre>`);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length });
        entry.status = 200;
        if (req.method === 'HEAD') return res.end();
        entry.bytes += html.length;
        return res.end(html);
      }
      // GET /:owner/:repo/releases/download/:tag/:asset -> 302 to the object host path
      if (segs.length === 6 && segs[2] === 'releases' && segs[3] === 'download') {
        if (segs[0] !== owner) return notFound();
        if (!findAsset(segs[1], segs[4], segs[5])) return notFound();
        const loc = `${base}/_objects/${encodeURIComponent(segs[1])}/${encodeURIComponent(segs[4])}/${encodeURIComponent(segs[5])}`;
        res.writeHead(302, { Location: loc, 'Content-Length': 0 });
        entry.status = 302;
        return res.end();
      }
      // GET /_objects/:repo/:tag/:asset
      if (segs.length === 4 && segs[0] === '_objects') return serveObject(req, res, entry, findAsset(segs[1], segs[2], segs[3]), segs[3], notFound, json);
      return notFound();
    } catch (e) {
      try { json(500, { message: String(e?.message ?? e) }); } catch { /* ignore */ }
    }
  });

  function serveObject(req, res, entry, file, name, notFound, json) {
    if (!file) return notFound();
    const size = fs.statSync(file).size;
    const range = parseRange(req.headers.range, size);
    if (range === 'bad') {
      res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Content-Length': 0, 'Accept-Ranges': 'bytes' });
      entry.status = 416;
      return res.end();
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : size - 1;
    const len = size === 0 ? 0 : end - start + 1;
    const headers = { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': len };
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    entry.status = range ? 206 : 200;
    res.writeHead(entry.status, headers);
    if (req.method === 'HEAD' || len === 0) return res.end();

    // fault injection (GET only, once per process)
    let cutAt = -1;
    if (cuts.has(name)) { cutAt = cuts.get(name); cuts.delete(name); }
    const wantsFlip = corrupts.has(name) && start === 0 && end === size - 1;
    const flipAt = wantsFlip ? Math.floor(size / 2) : -1;
    const stream = fs.createReadStream(file, { start, end, highWaterMark: slow ? Math.max(1, Math.min(65536, slow)) : 65536 });
    let sent = 0;
    res.on('close', () => stream.destroy());
    stream.on('data', (chunk) => {
      if (cutAt >= 0 && sent + chunk.length >= cutAt) {
        const part = chunk.subarray(0, cutAt - sent);
        stream.pause();
        const kill = () => { entry.bytes += part.length; res.socket?.destroy(); };
        if (part.length) res.write(part, kill); else kill();
        sent = cutAt;
        return;
      }
      if (flipAt >= 0 && corrupts.has(name) && sent <= flipAt && flipAt < sent + chunk.length) {
        chunk = Buffer.from(chunk);
        chunk[flipAt - sent] ^= 0xff;
        corrupts.delete(name);
      }
      sent += chunk.length;
      entry.bytes += chunk.length;
      const ok = res.write(chunk);
      if (slow) { stream.pause(); setTimeout(() => stream.resume(), (chunk.length / slow) * 1000); }
      else if (!ok) { stream.pause(); res.once('drain', () => stream.resume()); }
    });
    stream.on('end', () => res.end());
    stream.on('error', () => res.destroy());
  }

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(Number(opts.port ?? 0), HOST, resolve); });
  base = `http://${HOST}:${server.address().port}`;
  return {
    url: base,
    log,
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); }),
  };
}

function parseArgs(argv) {
  const o = { cut: [], corrupt: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`);
    const k = a.slice(2);
    const v = argv[++i];
    if (v === undefined) throw new Error(`--${k} needs a value`);
    if (k === 'cut' || k === 'corrupt') o[k].push(v); else o[k] = v;
  }
  return o;
}

async function main() {
  let a;
  try { a = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  if (!a.root) { console.error('--root <dir> is required'); process.exit(2); }
  const s = await startServer({ root: a.root, port: a.port ?? 0, owner: a.owner, log: a.log, cut: a.cut, corrupt: a.corrupt, slow: a.slow });
  console.log(`READY ${s.url}`);
  const stop = () => s.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
