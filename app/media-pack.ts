// SPDX-License-Identifier: GPL-3.0-only
// Media pack discovery + manifest validation (pure: all file system access is injected, so it is unit-testable).
import path from 'node:path';
import { isLocalLicense, normalizeFlavor, packDirNames } from '../core/flavor';
import type { Flavor, MediaItem, MediaKind, MediaPackManifest, MediaVariant } from '../core/types';

export type PackSource = 'user' | 'portable' | 'downloaded' | 'resources' | 'dev';
export interface PackCandidate { dir: string; source: PackSource }

export interface DiscoveryEnv {
  flavor: Flavor;
  /** process.env.PORTABLE_EXECUTABLE_DIR */
  portableDir?: string;
  /** Directory of the installed exe (path.dirname(process.execPath)). */
  installDir?: string;
  /** Electron userData: packs downloaded by the app land in <userData>/media/packs/<flavor> when the exe folder is not writable. */
  userDataDir?: string;
  /** process.resourcesPath */
  resourcesPath?: string;
  /** Dev repo root (app.getAppPath()). */
  repoRoot?: string;
  /** Folder chosen by the user in the panel (settings). */
  userDir?: string;
}

/** True when the path has a `local` (or legacy `private`) segment directly under a `packs` segment (the local pack location). */
export function looksLikeLocalPackPath(p: string): boolean {
  const parts = p.split(/[\\/]+/).map((s) => s.toLowerCase());
  for (let i = 0; i + 1 < parts.length; i++) if (parts[i] === 'packs' && (parts[i + 1] === 'local' || parts[i + 1] === 'private')) return true;
  return false;
}

/**
 * Directories to try, in priority order. A public build never builds, searches or accepts a local-media pack path.
 * The user-chosen folder is an explicit override, so it is tried first (it can be the pack folder itself, or a folder
 * holding `media/packs/<flavor>` or `packs/<flavor>`).
 */
export function candidatePackDirs(env: DiscoveryEnv): PackCandidate[] {
  const f = env.flavor;
  const dirs = packDirNames(f); // the local pack: `local`, then the legacy `private` folder
  const out: PackCandidate[] = [];
  const add = (dir: string | undefined, source: PackSource) => {
    if (!dir) return;
    if (f === 'public' && looksLikeLocalPackPath(dir)) return;
    out.push({ dir: path.normalize(dir), source });
  };
  if (env.userDir) {
    add(env.userDir, 'user');
    for (const d of dirs) { add(path.join(env.userDir, 'media', 'packs', d), 'user'); add(path.join(env.userDir, 'packs', d), 'user'); }
  }
  if (env.portableDir) for (const d of dirs) add(path.join(env.portableDir, 'media', 'packs', d), 'portable');
  if (env.installDir) for (const d of dirs) add(path.join(env.installDir, 'media', 'packs', d), 'portable');
  if (env.userDataDir) for (const d of dirs) add(path.join(env.userDataDir, 'media', 'packs', d), 'downloaded');
  if (env.resourcesPath) for (const d of dirs) add(path.join(env.resourcesPath, 'media', 'packs', d), 'resources');
  if (env.repoRoot) for (const d of dirs) add(path.join(env.repoRoot, 'media', 'packs', d), 'dev');
  const seen = new Set<string>();
  return out.filter((c) => { const k = c.dir.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Licence ids that mean "we do not know the licence": such an item may only live in a local-media pack, never in a public build. */
export const UNKNOWN_LICENSES: readonly string[] = ['unknown', 'unlicensed', 'unlicenced'];
export const isUnknownLicense = (id: unknown): boolean => typeof id === 'string' && UNKNOWN_LICENSES.includes(id.trim().toLowerCase());

const KINDS: readonly MediaKind[] = ['video', 'audio', 'image'];
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** A pack-relative file path: forward/back slashes, no absolute path, no drive, no `..`, no NUL. */
export function isSafeRelPath(p: unknown): p is string {
  if (!nonEmpty(p) || p.includes('\0')) return false;
  if (/^[a-zA-Z]:/.test(p) || p.startsWith('/') || p.startsWith('\\')) return false;
  return !p.split(/[\\/]/).some((s) => s === '..' || s === '');
}

function cleanVariant(v: unknown): MediaVariant | string {
  if (!isRec(v)) return 'variant is not an object';
  if (!isSafeRelPath(v.file)) return `unsafe or missing file "${String(v.file)}"`;
  if (!nonEmpty(v.codec)) return 'variant has no codec';
  if (!nonEmpty(v.mime)) return 'variant has no mime';
  const out: MediaVariant = {
    file: (v.file as string).replace(/\\/g, '/'),
    codec: v.codec,
    mime: v.mime,
    hdr: v.hdr === true,
    bytes: typeof v.bytes === 'number' && Number.isFinite(v.bytes) ? v.bytes : 0,
  };
  for (const k of ['width', 'height', 'fps', 'bitDepth'] as const) {
    const n = v[k];
    if (typeof n === 'number' && Number.isFinite(n)) out[k] = n;
  }
  return out;
}

export interface ValidatedPack { manifest: MediaPackManifest; warnings: string[] }

/**
 * Validate a parsed manifest. Returns an error string for a manifest that must be refused as a whole
 * (wrong shape, or a local-media manifest in a public build). Bad items are skipped with a warning.
 */
export function validateManifest(raw: unknown, flavor: Flavor, fileExists: (rel: string) => boolean = () => true): ValidatedPack | { error: string } {
  if (!isRec(raw)) return { error: 'manifest is not an object' };
  if (raw.version !== 1) return { error: `unsupported manifest version ${String(raw.version)}` };
  const packFlavor = normalizeFlavor(raw.flavor); // older packs say 'private'
  if (!packFlavor) return { error: `manifest has no valid flavor (${String(raw.flavor)})` };
  if (flavor === 'public' && packFlavor === 'local') return { error: 'a public build refuses a local-media pack' };
  if (!Array.isArray(raw.items)) return { error: 'manifest has no items array' };

  const warnings: string[] = [];
  const items: MediaItem[] = [];
  const seen = new Set<string>();
  raw.items.forEach((it, i) => {
    const label = isRec(it) && nonEmpty(it.id) ? it.id : `#${i}`;
    const skip = (why: string) => warnings.push(`item ${label} skipped: ${why}`);
    if (!isRec(it)) return skip('not an object');
    if (!nonEmpty(it.id)) return skip('no id');
    if (seen.has(it.id)) return skip('duplicate id');
    if (!nonEmpty(it.title)) return skip('no title');
    if (!KINDS.includes(it.kind as MediaKind)) return skip(`bad kind "${String(it.kind)}"`);
    if (!nonEmpty(it.licenseId)) return skip('no licenseId');
    if (flavor === 'public' && isLocalLicense(it.licenseId)) return skip('local-media item in a public pack');
    if (flavor === 'public' && isUnknownLicense(it.licenseId)) return skip('item with an unknown licence in a public pack');
    if (!Array.isArray(it.variants) || it.variants.length === 0) return skip('no variants');
    const variants: MediaVariant[] = [];
    for (const v of it.variants) {
      const c = cleanVariant(v);
      if (typeof c === 'string') { warnings.push(`item ${label}: variant dropped: ${c}`); continue; }
      if (!fileExists(c.file)) { warnings.push(`item ${label}: file missing: ${c.file}`); continue; }
      variants.push(c);
    }
    if (variants.length === 0) return skip('no usable variants');
    seen.add(it.id);
    const item: MediaItem = {
      id: it.id,
      title: it.title,
      kind: it.kind as MediaKind,
      purpose: typeof it.purpose === 'string' ? it.purpose : '',
      tags: Array.isArray(it.tags) ? it.tags.filter((t): t is string => typeof t === 'string') : [],
      loop: it.loop === true,
      variants,
      licenseId: isLocalLicense(it.licenseId) ? 'local' : isUnknownLicense(it.licenseId) ? 'unknown' : it.licenseId,
    };
    if (typeof it.durationSec === 'number' && Number.isFinite(it.durationSec)) item.durationSec = it.durationSec;
    if (typeof it.attribution === 'string' && it.attribution) item.attribution = it.attribution;
    items.push(item);
  });
  return {
    manifest: { version: 1, flavor: packFlavor, generated: typeof raw.generated === 'string' ? raw.generated : '', items },
    warnings,
  };
}

export interface FsLike {
  readText(file: string): string | null;       // null when missing/unreadable
  exists(file: string): boolean;
}

export interface LoadedPack {
  dir: string;
  source: PackSource;
  manifest: MediaPackManifest;
  warnings: string[];
}

export interface DiscoveryResult {
  pack: LoadedPack | null;
  searched: string[];
  /** Why candidates were rejected (invalid JSON, local-media manifest in a public build...). */
  problems: string[];
}

/** Try each candidate in order; the first whose manifest.json loads and validates wins. A missing pack is fine (pack = null). */
export function discoverPack(env: DiscoveryEnv, fs: FsLike): DiscoveryResult {
  const searched: string[] = [];
  const problems: string[] = [];
  for (const c of candidatePackDirs(env)) {
    searched.push(c.dir);
    const text = fs.readText(path.join(c.dir, 'manifest.json'));
    if (text === null) continue;
    let raw: unknown;
    try { raw = JSON.parse(text); } catch (e) { problems.push(`${c.dir}: manifest.json is not valid JSON`); continue; }
    const v = validateManifest(raw, env.flavor, (rel) => fs.exists(path.join(c.dir, rel)));
    if ('error' in v) { problems.push(`${c.dir}: ${v.error}`); continue; }
    return { pack: { dir: c.dir, source: c.source, manifest: v.manifest, warnings: v.warnings }, searched, problems };
  }
  return { pack: null, searched, problems };
}
