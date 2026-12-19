// SPDX-License-Identifier: GPL-3.0-only
// Find the newest pack release and validate its pack-manifest.json.
import { PACK_MANIFEST_ASSET, PACK_PART_MAX, type Flavor, type PackReleaseFile, type PackReleaseManifest } from '../../core/types';
import { isSafeRelPath } from '../media-pack';
import { normalizeFlavor } from '../../core/flavor';
import type { ResolvedDist } from './config';
import { DistError, type HttpClient } from './http';

export interface PackRelease {
  tag: string;
  version: string;
  manifest: PackReleaseManifest;
  /** Asset name -> download URL, for the assets this pack needs. */
  urls: Map<string, string>;
  totalBytes: number;
  /** Where the release page is (for messages). */
  page?: string;
}

interface Asset { name: string; size?: number; url: string }
interface ReleaseInfo { tag: string; name: string; published: number; assets: Asset[]; page?: string }

/** Names reserved for the app's own bookkeeping inside a pack folder. */
const RESERVED = new Set(['.ggxr-pack.json', '.pack-manifest.json']);
const SHA_RE = /^[0-9a-f]{64}$/;
const BAD_SEGMENT = /[<>:"|?*\u0000-\u001f]|[. ]$/;

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

export function isSafeAssetName(n: unknown): n is string {
  return typeof n === 'string' && n.length > 0 && n.length <= 200 && !/[\\/\u0000-\u001f]/.test(n) && n !== '.' && n !== '..' && !n.startsWith('.');
}

/** True when this path may be written inside a pack folder. */
export function isSafePackPath(p: unknown): p is string {
  if (!isSafeRelPath(p)) return false;
  const segs = p.replace(/\\/g, '/').split('/');
  if (segs.some((s) => BAD_SEGMENT.test(s))) return false;
  if (segs[0].toLowerCase() === '.download') return false;
  if (segs.length === 1 && RESERVED.has(segs[0].toLowerCase())) return false;
  return true;
}

/**
 * Validate a parsed pack-manifest.json. Throws DistError('invalid') with a plain message.
 * `assetNames` (when given) is the set of asset names in the release; every part must be one of them.
 */
export function parsePackManifest(raw: unknown, wantPack: Flavor, buildFlavor: Flavor, assets?: ReadonlyMap<string, Asset>): PackReleaseManifest {
  const bad = (why: string): never => { throw new DistError(`The pack file list (pack-manifest.json) is not valid: ${why}`, 'invalid'); };
  if (!isRec(raw)) return bad('not an object');
  if (raw.schema !== 1) return bad(`unsupported schema ${String(raw.schema)}`);
  const rawPack = normalizeFlavor(raw.pack); // 'private' is the older spelling of 'local'
  if (!rawPack) return bad('no pack name');
  if (buildFlavor === 'public' && rawPack !== 'public') throw new DistError('A public build does not accept a local-media pack', 'blocked');
  if (rawPack !== wantPack) return bad(`this is the ${rawPack} pack, expected ${wantPack}`);
  if (typeof raw.version !== 'string' || !/^[A-Za-z0-9._+-]{1,64}$/.test(raw.version)) return bad('bad version');
  if (typeof raw.created !== 'string') return bad('no created time');
  if (!Array.isArray(raw.files) || raw.files.length === 0) return bad('no files');
  const files: PackReleaseFile[] = [];
  const seenPaths = new Set<string>();
  const seenAssets = new Set<string>();
  let total = 0;
  for (const f of raw.files) {
    if (!isRec(f)) return bad('a file entry is not an object');
    if (!isSafePackPath(f.path)) return bad(`unsafe path "${String(f.path)}"`);
    const p = f.path.replace(/\\/g, '/');
    if (seenPaths.has(p.toLowerCase())) return bad(`duplicate path ${p}`);
    seenPaths.add(p.toLowerCase());
    if (!isCount(f.size)) return bad(`bad size for ${p}`);
    if (typeof f.sha256 !== 'string' || !SHA_RE.test(f.sha256)) return bad(`bad checksum for ${p}`);
    if (!Array.isArray(f.parts) || f.parts.length === 0) return bad(`${p} has no parts`);
    const parts: PackReleaseFile['parts'] = [];
    let sum = 0;
    for (const part of f.parts) {
      if (!isRec(part)) return bad(`a part of ${p} is not an object`);
      if (!isSafeAssetName(part.asset)) return bad(`bad asset name for ${p}`);
      if (seenAssets.has(part.asset)) return bad(`asset ${part.asset} is used twice`);
      seenAssets.add(part.asset);
      if (!isCount(part.size) || part.size > PACK_PART_MAX) return bad(`bad part size for ${part.asset}`);
      if (typeof part.sha256 !== 'string' || !SHA_RE.test(part.sha256)) return bad(`bad checksum for ${part.asset}`);
      if (assets) {
        const a = assets.get(part.asset);
        if (!a) return bad(`asset ${part.asset} is missing from the release`);
        if (a.size !== undefined && a.size !== part.size) return bad(`asset ${part.asset} has a different size than the pack list`);
      }
      sum += part.size;
      parts.push({ asset: part.asset, size: part.size, sha256: part.sha256 });
    }
    if (sum !== f.size) return bad(`the parts of ${p} add up to ${sum} bytes, expected ${f.size}`);
    if (parts.length === 1 && parts[0].sha256 !== f.sha256) return bad(`checksums of ${p} disagree`);
    total += f.size;
    files.push({ path: p, size: f.size, sha256: f.sha256, parts });
  }
  if (!files.some((f) => f.path === 'manifest.json')) return bad('manifest.json is not part of the pack');
  return { schema: 1, pack: rawPack, version: raw.version, created: raw.created, totalBytes: total, files };
}

function parseReleases(raw: unknown): ReleaseInfo[] {
  if (!Array.isArray(raw)) throw new DistError('The release list is not valid', 'invalid');
  const out: ReleaseInfo[] = [];
  for (const r of raw) {
    if (!isRec(r) || r.draft === true || typeof r.tag_name !== 'string') continue;
    const assets: Asset[] = [];
    if (Array.isArray(r.assets)) {
      for (const a of r.assets) {
        if (!isRec(a) || typeof a.name !== 'string' || typeof a.browser_download_url !== 'string') continue;
        assets.push({ name: a.name, url: a.browser_download_url, ...(isCount(a.size) ? { size: a.size } : {}) });
      }
    }
    const pub = typeof r.published_at === 'string' ? Date.parse(r.published_at) : NaN;
    out.push({ tag: r.tag_name, name: typeof r.name === 'string' ? r.name : '', published: Number.isFinite(pub) ? pub : 0, assets, ...(typeof r.html_url === 'string' ? { page: r.html_url } : {}) });
  }
  // Newest first (stable for equal or missing dates: the API already lists newest first).
  return out.map((r, i) => ({ r, i })).sort((a, b) => b.r.published - a.r.published || a.i - b.i).map((x) => x.r);
}

/**
 * Newest release of `want` that carries a pack-manifest.json. A public build only ever asks for the public pack:
 * releases tagged or named "private" or "local" are not even opened, and a manifest that names a local-media pack is refused.
 */
export async function findPackRelease(http: HttpClient, cfg: ResolvedDist, want: Flavor, buildFlavor: Flavor, signal?: AbortSignal): Promise<PackRelease | null> {
  if (buildFlavor === 'public' && want !== 'public') throw new DistError('A public build only uses the public pack', 'blocked');
  if (!cfg.configured) throw new DistError('This build has no download source set', 'invalid');
  const url = `${cfg.apiBase}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.packsRepo)}/releases`;
  const releases = parseReleases(await http.getJson(url, { signal }));
  let opened = 0;
  let otherPack = 0;
  for (const rel of releases) {
    const mAsset = rel.assets.find((a) => a.name === PACK_MANIFEST_ASSET);
    if (!mAsset) continue;
    if (buildFlavor === 'public' && /private|local/i.test(`${rel.tag} ${rel.name}`)) continue;
    if (++opened > 12) break;
    let raw: unknown;
    try { raw = await http.getJson(mAsset.url, { signal }); } catch (e) { if (e instanceof DistError && e.kind === 'aborted') throw e; continue; }
    if (isRec(raw) && normalizeFlavor(raw.pack) !== want) {
      // A release whose manifest names another pack is never used (for a public build: never trusted).
      otherPack++;
      continue;
    }
    const byName = new Map(rel.assets.map((a) => [a.name, a] as const));
    const manifest = parsePackManifest(raw, want, buildFlavor, byName);
    const urls = new Map<string, string>();
    for (const f of manifest.files) for (const p of f.parts) urls.set(p.asset, byName.get(p.asset)!.url);
    return { tag: rel.tag, version: manifest.version, manifest, urls, totalBytes: manifest.totalBytes, ...(rel.page ? { page: rel.page } : {}) };
  }
  if (otherPack > 0) throw new DistError(`No ${want} pack found. ${otherPack} release${otherPack === 1 ? '' : 's'} had a manifest for a different pack and ${otherPack === 1 ? 'was' : 'were'} skipped`, 'invalid');
  return null;
}
