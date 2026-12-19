// SPDX-License-Identifier: GPL-3.0-only
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs without types
import { mirrorDir } from './mirror.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-mirror-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('mirrorDir', () => {
  it('copies, skips unchanged files, updates changed ones and removes extras', () => {
    const src = path.join(tmp, 'src');
    const dst = path.join(tmp, 'out', 'dst');
    fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(src, 'a.txt'), 'aaa');
    fs.writeFileSync(path.join(src, 'sub', 'b.txt'), 'bbb');
    expect(mirrorDir(src, dst)).toMatchObject({ copied: 2, skipped: 0, removed: 0 });
    expect(mirrorDir(src, dst)).toMatchObject({ copied: 0, skipped: 2, removed: 0 });
    fs.writeFileSync(path.join(src, 'a.txt'), 'aaaa');
    fs.writeFileSync(path.join(dst, 'extra.txt'), 'x');
    expect(mirrorDir(src, dst)).toMatchObject({ copied: 1, skipped: 1, removed: 1 });
    expect(fs.readFileSync(path.join(dst, 'a.txt'), 'utf8')).toBe('aaaa');
    expect(fs.existsSync(path.join(dst, 'extra.txt'))).toBe(false);
  });
});
