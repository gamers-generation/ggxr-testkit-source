// SPDX-License-Identifier: GPL-3.0-only
// QA "packs" mode helpers (pure): step list parsing and the tamper guard. The runner itself is core/ui/qa-packs.ts.
import fs from 'node:fs';
import path from 'node:path';
import { isSafeRelPath } from './media-pack';

export const PACK_QA_STEPS = ['firstrun', 'enable', 'check', 'install', 'verify', 'tamper', 'remove', 'update'] as const;
export type PackQaStep = (typeof PACK_QA_STEPS)[number];
export const DEFAULT_PACK_QA_STEPS: readonly PackQaStep[] = ['enable', 'check', 'install', 'verify', 'tamper', 'verify', 'remove'];

/** Accepts an array or a comma separated string. Unknown names are dropped; an empty result falls back to the default list. */
export function parsePackSteps(v: unknown): PackQaStep[] {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
  const out = raw.map((s) => String(s).trim().toLowerCase()).filter((s): s is PackQaStep => (PACK_QA_STEPS as readonly string[]).includes(s));
  return out.length ? out.slice(0, 40) : [...DEFAULT_PACK_QA_STEPS];
}

/** Absolute path of `rel` inside `installDir`, or null when it would leave the folder (or is not a plain relative path). */
export function tamperTarget(installDir: string, rel: string): string | null {
  if (!isSafeRelPath(rel)) return null;
  const root = path.resolve(installDir);
  const full = path.resolve(root, rel);
  const r = path.relative(root, full);
  return r !== '' && !r.startsWith('..') && !path.isAbsolute(r) ? full : null;
}

export interface TamperResult { ok: boolean; file?: string; error?: string }

/**
 * QA only: append one byte to the first file of the pack that is not manifest.json, so verify must report it.
 * Refuses unless `qa` is true, and never touches anything outside `installDir`.
 */
export function tamperPack(o: { qa: boolean; installDir: string; files: readonly string[] }): TamperResult {
  if (!o.qa) return { ok: false, error: 'tamper is only available in QA mode' };
  const rel = o.files.find((f) => f !== 'manifest.json' && tamperTarget(o.installDir, f) !== null);
  if (!rel) return { ok: false, error: 'no file to tamper with' };
  const full = tamperTarget(o.installDir, rel);
  if (!full) return { ok: false, error: 'unsafe path' };
  try {
    if (!fs.statSync(full).isFile()) return { ok: false, error: `${rel} is not a file` };
    fs.appendFileSync(full, Buffer.from([0x42]));
    return { ok: true, file: rel };
  } catch (e) { return { ok: false, error: String((e as Error).message) }; }
}
