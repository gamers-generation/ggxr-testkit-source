// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { releaseFiles } from './release-list.mjs';

describe('public release file list', () => {
  const f: { built: string; name: string; need: string }[] = releaseFiles('1.2.3');
  it('uploads every file under a dashed name with no spaces', () => {
    for (const x of f) expect(x.name).not.toMatch(/\s/);
    expect(f.map((x) => x.name)).toEqual([
      'HPDL-1.2.3.zip', 'HPDL-Lite-1.2.3.zip', 'HPDL-Lite-1.2.3.exe',
      'HPDL-Setup-1.2.3.exe', 'HPDL-Setup-1.2.3.exe.blockmap', 'latest.yml', 'HPDL-1.2.3.apk',
    ]);
  });
  it('only the Full zip is required; Lite and the installer are optional', () => {
    expect(f.filter((x) => x.need === 'required').map((x) => x.name)).toEqual(['HPDL-1.2.3.zip']);
    expect(f.find((x) => x.name.startsWith('HPDL-Lite-1.2.3.exe'))?.built).toBe('HPDL-Lite-1.2.3.exe');
  });
  it('includes exactly one .apk asset (Obtainium matches it by extension)', () => {
    expect(f.filter((x) => x.name.endsWith('.apk')).map((x) => x.name)).toEqual(['HPDL-1.2.3.apk']);
  });
});
