// SPDX-License-Identifier: GPL-3.0-only
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_DATA_FOLDER, PORTABLE_FLAG, planDataPaths, type FsLike } from './portable';

const dirs: string[] = [];
const tmp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-portable-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe('planDataPaths', () => {
  it('keeps the default locations when there is no flag (Setup install, win-unpacked)', () => {
    const d = tmp();
    expect(planDataPaths(d)).toEqual({ mode: 'installed', userData: null, reportsDir: null });
    expect(fs.existsSync(path.join(d, 'data'))).toBe(false);
  });

  it('uses <exe dir>\\data and data\\reports when the flag is there', () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, PORTABLE_FLAG), '');
    const p = planDataPaths(d);
    expect(p.mode).toBe('portable');
    expect(p.userData).toBe(path.join(d, 'data'));
    expect(p.reportsDir).toBe(path.join(d, 'data', 'reports'));
    // The data folder is created and the write probe is cleaned up.
    expect(fs.readdirSync(path.join(d, 'data'))).toEqual([]);
  });

  it('the public single-file exe is portable without a flag: data next to the exe the user sees', () => {
    const d = tmp();
    const p = planDataPaths(d, fs, { alwaysPortable: true });
    expect(p).toEqual({ mode: 'portable', userData: path.join(d, 'data'), reportsDir: path.join(d, 'data', 'reports') });
    expect(fs.existsSync(path.join(d, PORTABLE_FLAG))).toBe(false);
  });

  it('does not guess from the path: a folder named like a zip extract without the flag stays installed', () => {
    const d = path.join(tmp(), 'HPDL (private) 0.1.0');
    fs.mkdirSync(d);
    expect(planDataPaths(d).mode).toBe('installed');
  });

  it('falls back to the default locations when the exe folder is not writable', () => {
    const ro: FsLike = {
      existsSync: (p) => p.endsWith(PORTABLE_FLAG),
      mkdirSync: () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); },
      writeFileSync: () => undefined,
      rmSync: () => undefined,
    };
    const p = planDataPaths('C:\\Program Files\\GGXR', ro);
    expect(p.mode).toBe('fallback');
    expect(p.userData).toBeNull();
    expect(p.reportsDir).toBeNull();
    expect(p.reason).toContain('EPERM');
    expect(p.reason).toContain(path.join('C:\\Program Files\\GGXR', 'data'));
  });

  it('falls back when the folder exists but a file cannot be written in it', () => {
    const ro: FsLike = {
      existsSync: () => true,
      mkdirSync: () => undefined,
      writeFileSync: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); },
      rmSync: () => undefined,
    };
    const p = planDataPaths('D:\\kit', ro);
    expect(p.mode).toBe('fallback');
    expect(p.reason).toContain('EACCES');
  });
  it('installed builds keep the settings folder of the old name, whatever the product is called', () => {
    expect(APP_DATA_FOLDER).toBe('GGXR Test Kit');
  });
});
