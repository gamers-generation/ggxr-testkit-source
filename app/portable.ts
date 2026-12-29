// SPDX-License-Identifier: GPL-3.0-only
// Self-contained zip build and public single-file exe: when PORTABLE_FLAG sits next to the exe (scripts/zip.mjs adds it to the zip only), or for the public single-file exe,
// all app data lives in <exe dir>\data and reports in <exe dir>\data\reports. The installed Setup build and
// win-unpacked have no flag and keep the usual %APPDATA% and Documents\GGXR Reports locations.
// If the exe folder can't be written (e.g. unzipped under Program Files), it falls back to those usual places.
import fs from 'node:fs';
import path from 'node:path';

export const PORTABLE_FLAG = 'portable.flag';

export interface DataPlan {
  /** 'portable': data next to the exe. 'installed': no flag. 'fallback': flag found but the folder is not writable. */
  mode: 'portable' | 'installed' | 'fallback';
  /** userData to set before ready, or null to keep Electron's default. */
  userData: string | null;
  /** Reports folder, or null for the default (Documents\GGXR Reports). */
  reportsDir: string | null;
  /** Why the fallback was taken (portable mode only). */
  reason?: string;
}

/** The fs calls used here, so tests can fake a read-only folder. */
export interface FsLike {
  existsSync(p: string): boolean;
  mkdirSync(p: string, o: { recursive: true }): unknown;
  writeFileSync(p: string, data: string): void;
  rmSync(p: string, o: { force: true }): void;
}

/**
 * Name of the settings folder in %APPDATA% for installed builds. It is the app's name up to 0.2.0 and must never follow a
 * rename: Electron would otherwise use the current product name and existing installs would start with empty settings.
 */
export const APP_DATA_FOLDER = 'GGXR Test Kit';

/**
 * `exeDir` is the folder the user sees the exe in: PORTABLE_EXECUTABLE_DIR for the single-file exe (its real
 * process.execPath is a temp unpack folder), else the folder of process.execPath.
 * `alwaysPortable` (the public single-file Lite exe) keeps data next to the exe without a portable.flag, since a
 * single exe has no room for one.
 */
export function planDataPaths(exeDir: string, fsx: FsLike = fs, opts: { alwaysPortable?: boolean } = {}): DataPlan {
  if (!opts.alwaysPortable && !fsx.existsSync(path.join(exeDir, PORTABLE_FLAG))) return { mode: 'installed', userData: null, reportsDir: null };
  const data = path.join(exeDir, 'data');
  const probe = path.join(data, `.write-test-${process.pid}`);
  try {
    fsx.mkdirSync(data, { recursive: true });
    fsx.writeFileSync(probe, 'ok');
    fsx.rmSync(probe, { force: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return { mode: 'fallback', userData: null, reportsDir: null, reason: `${data} is not writable (${code ?? String(err)})` };
  }
  return { mode: 'portable', userData: data, reportsDir: path.join(data, 'reports') };
}
