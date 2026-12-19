// SPDX-License-Identifier: GPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { firstRunPrompt, type FirstRunInput } from './first-run';
import { PUBLIC_PACK_HINT } from './config';
import { promptLines } from '../../core/ui/media-prompt';

const base: FirstRunInput = {
  flavor: 'public', answered: false, packFound: false, configured: true,
  hint: { version: '2026.12.01', bytes: 1066337488 }, installDir: 'E:\\Kit\\data\\media\\packs', source: 'github.com/gamers-generation/ggxr-media',
};

describe('first-run media prompt', () => {
  it('shows once for a public build with no pack', () => {
    expect(firstRunPrompt(base)).toEqual({ version: '2026.12.01', bytes: 1066337488, installDir: 'E:\\Kit\\data\\media\\packs', source: 'github.com/gamers-generation/ggxr-media' });
  });
  it('never shows for the local-media build, after an answer, with a pack, or without a download source', () => {
    expect(firstRunPrompt({ ...base, flavor: 'local' })).toBeNull();
    expect(firstRunPrompt({ ...base, answered: true })).toBeNull();
    expect(firstRunPrompt({ ...base, packFound: true })).toBeNull();
    expect(firstRunPrompt({ ...base, configured: false })).toBeNull();
  });
  it('says what, how big, where it goes and where it comes from', () => {
    const l = promptLines(firstRunPrompt(base)!);
    expect(l[0]).toMatch(/media pack/);
    expect(l[1]).toBe('Size: 1.07 GB (pack 2026.12.01)');
    expect(l[2]).toBe('Saved to: E:\\Kit\\data\\media\\packs');
    expect(l[3]).toBe('Downloaded from: github.com/gamers-generation/ggxr-media');
  });
  it('the size hint matches the newest local pack release, when one is here', () => {
    const dir = path.resolve(__dirname, '..', '..', 'release', 'packs');
    const rel = fs.existsSync(dir) ? fs.readdirSync(dir).filter((d) => d.startsWith('public-')).sort().pop() : undefined;
    if (!rel) return; // public source checkout: no release folder
    const m = JSON.parse(fs.readFileSync(path.join(dir, rel, 'pack-manifest.json'), 'utf8')) as { version: string; totalBytes: number };
    expect(PUBLIC_PACK_HINT).toEqual({ version: m.version, bytes: m.totalBytes });
  });
});
