// SPDX-License-Identifier: GPL-3.0-only
// Live check against the real GitHub releases. Skipped unless GGXR_LIVE=1, so normal test runs never touch the network.
// It uses the app's own HTTP client, allowlist and release parser, and records every URL the client asks the allowlist about
// (the first URL and each redirect hop).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isAllowedUrl } from './allowlist';
import { resolveDist } from './config';
import { createHttp } from './http';
import { findPackRelease } from './releases';
import { fetchLatest } from './update';

const LIVE = process.env.GGXR_LIVE === '1';
const hops: string[] = [];
const cfg = resolveDist([]);
const http = createHttp({
  allow: (u) => { hops.push(u); return isAllowedUrl(u, cfg.base); },
  userAgent: 'HPDL/0.1.0 (live test)',
});
const host = (u: string): string => new URL(u).host;

describe.skipIf(!LIVE)('live GitHub releases', () => {
  it('finds the public pack release and downloads a small asset through the allowlist', async () => {
    expect(cfg.configured).toBe(true);
    const rel = await findPackRelease(http, cfg, 'public', 'public');
    expect(rel).not.toBeNull();
    const lic = rel!.manifest.files.find((f) => f.path === 'LICENSES.json')!;
    const part = lic.parts[0];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-live-'));
    const dest = path.join(dir, 'LICENSES.json');
    hops.length = 0;
    await http.download(rel!.urls.get(part.asset)!, dest, { expectedSize: part.size });
    const sha = createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
    fs.rmSync(dir, { recursive: true, force: true });
    expect(sha).toBe(part.sha256);
    const hosts = hops.map(host);
    console.log(`[live] pack ${rel!.tag} v${rel!.version}: download hops ${hosts.join(' -> ')}`);
    expect(hosts.length).toBeGreaterThanOrEqual(2); // GitHub always redirects asset downloads
    for (const h of hosts) expect(isAllowedUrl(`https://${h}/`, null)).toBe(true);
  }, 60_000);

  it('reports the newest version as up to date, and an old one as outdated', async () => {
    hops.length = 0;
    expect(await fetchLatest(http, cfg, '99.0.0')).toBe('current');
    console.log(`[live] update check hops ${hops.map(host).join(' -> ')}`);
    const older = await fetchLatest(http, cfg, '0.0.9');
    expect(older).not.toBe('current');
    console.log(`[live] as 0.0.9: ${JSON.stringify(older)}`);
  }, 30_000);
});
