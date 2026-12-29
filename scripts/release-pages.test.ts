// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { addBanner, missingFiles, namedFiles } from './release-pages.mjs';

describe('release pages', () => {
  it('finds release file names however the page writes them', () => {
    const body = '- `HPDL-Lite-0.1.1.exe` (106 MB)\n- HPDL Setup 0.1.1.exe\n- `HPDL-Setup-0.1.1.exe.blockmap`\n- `latest.yml` and `pack-manifest.json`';
    expect(namedFiles(body).sort()).toEqual(['HPDL-Lite-0.1.1.exe', 'HPDL-Setup-0.1.1.exe', 'HPDL-Setup-0.1.1.exe.blockmap', 'latest.yml', 'pack-manifest.json'].sort());
  });
  it('still finds files released under the old name', () => {
    expect(namedFiles('`GGXR-Test-Kit-Lite-0.2.0.exe` and GGXR Test Kit Setup 0.2.0.exe').sort()).toEqual(['GGXR-Test-Kit-Lite-0.2.0.exe', 'GGXR-Test-Kit-Setup-0.2.0.exe']);
  });
  it('reports a named file the release no longer has', () => {
    const body = 'Download `HPDL-0.1.1.zip` or `HPDL-Lite-0.1.1.zip`.';
    expect(missingFiles(body, ['HPDL-Lite-0.1.1.zip'])).toEqual(['HPDL-0.1.1.zip']);
    expect(missingFiles(body, ['HPDL-0.1.1.zip', 'HPDL-Lite-0.1.1.zip'])).toEqual([]);
  });
  it('ignores names inside the quoted banner', () => {
    expect(missingFiles('> The `HPDL-0.1.2.apk` is gone.\n\nNothing else.', [])).toEqual([]);
  });
  it('does not count words like "the latest release" as files', () => {
    expect(namedFiles('Use the latest release. Settings stay in a data folder next to the exe.')).toEqual([]);
  });
  it('adds the banner once', () => {
    const once = addBanner('Notes', 'https://x/latest', 'The zip is gone.');
    expect(once).toBe('> **Old version.** Use the [latest release](https://x/latest) instead.\n> The zip is gone.\n\nNotes');
    expect(addBanner(once, 'https://x/latest')).toBe(once);
  });
});
