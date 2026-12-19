// SPDX-License-Identifier: GPL-3.0-only
// Distribution settings (P4.5): where packs are published, and the QA-only loopback override.
import type { DistConfig } from '../../core/types';
import distJson from '../../dist.config.json';

/**
 * Read from dist.config.json at the repo root, which electron-builder.config.cjs reads too (one place).
 * Owner: gamers-generation (named by Kenzo 2026-12-04). An empty owner makes downloads and updates report "no download source set".
 */
export const DIST: DistConfig = { owner: distJson.owner, appRepo: distJson.appRepo, packsRepo: distJson.packsRepo };

/**
 * Version and size of the newest public pack release, shown by the first-run prompt before anything touches the network
 * (the app does not contact GitHub until the user says yes). Update `publicPack` in dist.config.json with each pack release;
 * the real size comes from the release's pack-manifest.json once the download starts.
 */
export const PUBLIC_PACK_HINT: { version: string; bytes: number } = distJson.publicPack;

/** Owner always used with the loopback QA override, so fake-server QA never depends on the real owner. */
export const QA_OWNER = 'ggtest';

export const DIST_BASE_ARG = '--ggxr-dist-base=';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export interface DistBaseResult { base: string | null; warnings: string[] }

/** `--ggxr-dist-base=http://127.0.0.1:<port>`: accepted for loopback hosts only, anything else is ignored with a warning. */
export function parseDistBase(argv: readonly string[]): DistBaseResult {
  const warnings: string[] = [];
  const arg = argv.find((a) => a.startsWith(DIST_BASE_ARG));
  if (!arg) return { base: null, warnings };
  const raw = arg.slice(DIST_BASE_ARG.length);
  let u: URL;
  try { u = new URL(raw); } catch { return { base: null, warnings: [`--ggxr-dist-base ignored: "${raw}" is not a valid URL`] }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { base: null, warnings: [`--ggxr-dist-base ignored: "${u.protocol}" is not http or https`] };
  if (!LOOPBACK_HOSTS.has(u.hostname)) return { base: null, warnings: [`--ggxr-dist-base ignored: ${u.hostname} is not a loopback address`] };
  if (u.username || u.password) return { base: null, warnings: ['--ggxr-dist-base ignored: credentials in the URL are not allowed'] };
  return { base: u.origin, warnings };
}

export interface ResolvedDist {
  /** Loopback origin for QA, or null for the real GitHub hosts. */
  base: string | null;
  owner: string;
  appRepo: string;
  packsRepo: string;
  /** Root of the releases API (GitHub, or the loopback fake server). */
  apiBase: string;
  /** False while there is no owner: downloads then say "no download source set". */
  configured: boolean;
  warnings: string[];
}

const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

export function resolveDist(argv: readonly string[], dist: DistConfig = DIST): ResolvedDist {
  const { base, warnings } = parseDistBase(argv);
  const owner = base ? QA_OWNER : dist.owner;
  const okNames = NAME_RE.test(dist.packsRepo) && NAME_RE.test(dist.appRepo) && (owner === '' || NAME_RE.test(owner));
  if (!okNames) warnings.push('distribution settings have an invalid owner or repository name');
  return {
    base,
    owner,
    appRepo: dist.appRepo,
    packsRepo: dist.packsRepo,
    apiBase: base ?? 'https://api.github.com',
    configured: owner !== '' && okNames,
    warnings,
  };
}
