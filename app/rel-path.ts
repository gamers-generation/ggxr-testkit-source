// SPDX-License-Identifier: GPL-3.0-only
/** A pack-relative file path: forward/back slashes, no absolute path, no drive, no `..`, no NUL. */
export function isSafeRelPath(p: unknown): p is string {
  if (typeof p !== 'string' || p.trim() === '' || p.includes('\0')) return false;
  if (/^[a-zA-Z]:/.test(p) || p.startsWith('/') || p.startsWith('\\')) return false;
  return !p.split(/[\\/]/).some((s) => s === '..' || s === '');
}
