// SPDX-License-Identifier: GPL-3.0-only
// Host allowlist for every download request and every redirect hop.

export const ALLOWED_HOSTS: readonly string[] = [
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
];

export const MAX_REDIRECTS = 5;

/**
 * Real use: https only, exactly one of the GitHub hosts, default port, no credentials.
 * With a loopback dist base (QA): only that exact origin is allowed, GitHub is not.
 */
export function isAllowedUrl(url: string, base?: string | null): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.username || u.password) return false;
  if (base) return u.origin === base;
  if (u.protocol !== 'https:') return false;
  if (u.port !== '') return false;
  return ALLOWED_HOSTS.includes(u.hostname.toLowerCase());
}
