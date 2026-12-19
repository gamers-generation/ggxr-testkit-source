// SPDX-License-Identifier: GPL-3.0-only
// Re-hash every installed file against the pack list saved at install time (.pack-manifest.json).
import path from 'node:path';
import { PACK_LIST, readPackList } from './finalize';
import { DistError } from './http';
import { Meter, isFile, sha256File, sizeOf, throwIfAborted, type Progress } from './util';

export interface VerifyProblem { path: string; reason: 'missing' | 'size' | 'hash' }
export interface VerifyResult { ok: boolean; checked: number; bad: VerifyProblem[]; error?: string }

export async function verifyPack(dir: string, opts: { signal?: AbortSignal; onProgress?: (p: Progress) => void } = {}): Promise<VerifyResult> {
  const list = readPackList(dir);
  if (!list) return { ok: false, checked: 0, bad: [], error: `This pack has no checksum list (${PACK_LIST}), so it can't be verified. Install it again from a download or a folder` };
  const total = list.files.reduce((n, f) => n + f.size, 0);
  const meter = new Meter(total, opts.onProgress);
  const bad: VerifyProblem[] = [];
  for (const f of list.files) {
    throwIfAborted(opts.signal);
    meter.setFile(f.path);
    const p = path.join(dir, f.path);
    if (!isFile(p)) { bad.push({ path: f.path, reason: 'missing' }); meter.add(f.size); continue; }
    if (sizeOf(p) !== f.size) { bad.push({ path: f.path, reason: 'size' }); meter.add(f.size); continue; }
    try {
      const h = await sha256File(p, { ...(opts.signal ? { signal: opts.signal } : {}), onBytes: (n) => meter.add(n) });
      if (h !== f.sha256) bad.push({ path: f.path, reason: 'hash' });
    } catch (e) {
      if (e instanceof DistError) throw e;
      bad.push({ path: f.path, reason: 'missing' });
    }
  }
  meter.emit(true);
  return { ok: bad.length === 0, checked: list.files.length, bad };
}
