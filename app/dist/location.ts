// SPDX-License-Identifier: GPL-3.0-only
// Where downloaded packs are installed: data\media next to the exe for portable builds, else next to the exe when that
// folder can be written, else in userData.
import fs from 'node:fs';
import path from 'node:path';

export interface ProbeFs {
  mkdirSync(p: string, o: { recursive: true }): unknown;
  writeFileSync(p: string, data: string): void;
  rmSync(p: string, o: { force: true }): void;
}

export interface InstallRoot {
  /** `<...>/media/packs`: a pack lands in `<root>/<flavor>`. */
  root: string;
  /** exe: <exe dir>\media\packs. data: <exe dir>\data\media\packs (zip and Lite builds). userData: %APPDATA% (installed build, or a read-only exe folder). */
  kind: 'exe' | 'data' | 'userData';
}

/**
 * `exeDir` is the folder of the exe (PORTABLE_EXECUTABLE_DIR for the portable build). An unpackaged run (dev) is inside
 * Electron's own folder, so it always uses userData. The write probe is the same idea as app/portable.ts.
 */
export function planInstallRoot(o: { exeDir: string; userData: string; packaged: boolean; portableData?: boolean }, fsx: ProbeFs = fs): InstallRoot {
  const fallback: InstallRoot = { root: path.join(o.userData, 'media', 'packs'), kind: 'userData' };
  if (!o.packaged) return fallback;
  // Portable builds (zip, Lite exe): userData already is <exe dir>\data and was probed writable, so packs go in data\media.
  if (o.portableData) return { root: fallback.root, kind: 'data' };
  const root = path.join(o.exeDir, 'media', 'packs');
  const probe = path.join(root, `.write-test-${process.pid}`);
  try {
    fsx.mkdirSync(root, { recursive: true });
    fsx.writeFileSync(probe, 'ok');
    fsx.rmSync(probe, { force: true });
  } catch {
    return fallback;
  }
  return { root, kind: 'exe' };
}

export function freeBytesOf(dir: string): number | null {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch { return null; }
}
