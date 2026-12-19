// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { selectLite, verifyFiles } from '../../scripts/android-media.mjs';
// @ts-expect-error plain .mjs script without types
import { phraseHash, tokenHash } from '../../media/tools/blocked-media.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const v = (file: string, codec: string, mb: number) => ({ file, codec, mime: '', hdr: false, bytes: mb * 1e6 });
const manifest = {
  flavor: 'public',
  items: [
    { id: 'sig', kind: 'audio', licenseId: 'generated', variants: [v('a/sig.wav', 'pcm', 8), v('a/sig.opus', 'opus', 0.5)] },
    { id: 'music', kind: 'audio', licenseId: 'owned-by-Kenzo', variants: [v('m/x.mp3', 'mp3', 3), v('m/x.opus', 'opus', 3)] },
    { id: 'big', kind: 'video', licenseId: 'CC-BY-3.0', variants: [v('v/big.mp4', 'h264', 250)] },
    { id: 'hdr', kind: 'video', licenseId: 'CC-BY-4.0', variants: [v('v/h.hevc.mp4', 'hevc', 11), v('v/h.av1.mp4', 'av1', 4)] },
  ],
};
const ledger = { files: {
  'a/sig.opus': { license: 'generated' }, 'm/x.opus': { license: 'owned-by-Kenzo' }, 'm/x.mp3': { license: 'owned-by-Kenzo' },
  'v/h.av1.mp4': { license: 'CC-BY-4.0', attribution: 'Cosmos Laundromat (c) Blender Foundation' }, 'v/h.hevc.mp4': { license: 'CC-BY-4.0', attribution: 'x' },
} };

describe('selectLite', () => {
  it('keeps Opus for audio, drops WAV and files over the cap', () => {
    const s = selectLite(manifest, ledger, { maxFileBytes: 10e6, maxTotalBytes: 60e6 });
    expect(s.files).toEqual(['a/sig.opus', 'm/x.opus', 'v/h.av1.mp4']);
    expect(s.dropped).toEqual(['big']);
    expect(s.bytes).toBeCloseTo(7.5e6);
  });

  it('respects the total budget', () => {
    const s = selectLite(manifest, ledger, { maxFileBytes: 10e6, maxTotalBytes: 3.6e6 });
    expect(s.items.map((i: { id: string }) => i.id)).toEqual(['sig', 'music']);
  });

  it('refuses a private pack or a file without a licence entry', () => {
    expect(() => selectLite({ ...manifest, flavor: 'private' }, ledger)).toThrow(/public/);
    expect(() => selectLite(manifest, { files: { ...ledger.files, 'a/sig.opus': undefined } })).toThrow(/sig.opus/);
    expect(() => selectLite({ flavor: 'public', items: [{ id: 'p', kind: 'video', licenseId: 'private', variants: [] }] }, ledger)).toThrow(/public licence/);
  });

  it('needs an attribution for CC-BY files', () => {
    expect(() => selectLite(manifest, { files: { ...ledger.files, 'v/h.av1.mp4': { license: 'CC-BY-4.0' } } })).toThrow(/attribution/);
  });
});

describe('blocked media in the APK subset', () => {
  const sha = (c: string) => crypto.createHash('sha256').update(c).digest('hex');
  const blocked = { ids: [tokenHash('blk-track')], phrases: [phraseHash('Blocked Track Title')], files: [sha('BLOCKED-BYTES')] };
  const mf = (items: unknown[]) => ({ flavor: 'public', items });
  const one = (over: Record<string, unknown>, file = 'm/ok.opus') => ({ id: 'ok', title: 't', kind: 'audio', licenseId: 'generated', variants: [v(file, 'opus', 1)], ...over });
  const led = (file = 'm/ok.opus', lic = 'generated') => ({ files: { [file]: { license: lic } } });

  it('refuses an item by id, by title and by file name', () => {
    expect(() => selectLite(mf([one({ id: 'blk-track' })]), led(), { blocked })).toThrow(/blocked media/);
    expect(() => selectLite(mf([one({ title: 'Blocked Track Title (Extended)' })]), led(), { blocked })).toThrow(/blocked media/);
    expect(() => selectLite(mf([one({}, 'music/blk-track.opus')]), led('music/blk-track.opus'), { blocked })).toThrow(/blocked media/);
    expect(selectLite(mf([one({})]), led(), { blocked }).files).toEqual(['m/ok.opus']);
  });
  it('refuses an item or file whose licence is unknown', () => {
    expect(() => selectLite(mf([one({ licenseId: 'unknown' })]), led(), { blocked })).toThrow(/no public licence/);
    expect(() => selectLite(mf([one({})]), led('m/ok.opus', 'unknown'), { blocked })).toThrow(/unknown licence/);
  });
  it('refuses a file with a blocked sha256 whatever its name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-am-'));
    try {
      fs.mkdirSync(path.join(dir, 'm'));
      fs.writeFileSync(path.join(dir, 'm', 'ok.opus'), 'BLOCKED-BYTES');
      const sel = selectLite(mf([one({})]), led(), { blocked });
      expect(() => verifyFiles(dir, sel, { files: { 'm/ok.opus': { license: 'generated', sha256: sha('BLOCKED-BYTES') } } }, { blocked })).toThrow(/blocked media/);
      fs.writeFileSync(path.join(dir, 'm', 'ok.opus'), 'fine');
      expect(() => verifyFiles(dir, sel, { files: { 'm/ok.opus': { license: 'generated', sha256: sha('fine') } } }, { blocked })).not.toThrow();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
