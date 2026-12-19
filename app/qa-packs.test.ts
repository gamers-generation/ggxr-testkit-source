// SPDX-License-Identifier: GPL-3.0-only
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseQaArg } from './qa';
import { DEFAULT_PACK_QA_STEPS, parsePackSteps, tamperPack, tamperTarget } from './qa-packs';

describe('packs QA options', () => {
  const arg = (o: unknown): string[] => [`--ggxr-qa=${JSON.stringify(o)}`];
  it('parses the packs mode with its steps and pack', () => {
    const o = parseQaArg(arg({ mode: 'packs', pack: 'local', steps: 'enable, check,install,verify,tamper,verify,remove,update', out: 'x.json' }))!;
    expect(o.mode).toBe('packs');
    expect(o.pack).toBe('local');
    expect(parseQaArg(arg({ mode: 'packs', pack: 'private' }))!.pack).toBe('local'); // old spelling still works
    expect(o.steps).toEqual(['enable', 'check', 'install', 'verify', 'tamper', 'verify', 'remove', 'update']);
    expect(o.timeoutMs).toBe(900_000);
  });
  it('defaults to the public pack and the standard step list, and drops unknown steps', () => {
    const o = parseQaArg(arg({ mode: 'packs', out: 'x.json' }))!;
    expect(o.pack).toBe('public');
    expect(o.steps).toEqual([...DEFAULT_PACK_QA_STEPS]);
    expect(parsePackSteps(['install', 'format-disk', 'VERIFY'])).toEqual(['install', 'verify']);
    expect(parsePackSteps('nonsense')).toEqual([...DEFAULT_PACK_QA_STEPS]);
  });
  it('keeps the other modes unchanged', () => {
    expect(parseQaArg(arg({ mode: 'quick' }))!.mode).toBe('quick');
    expect(parseQaArg(arg({}))!.mode).toBe('playlist');
    expect(parseQaArg(['--other'])).toBeNull();
  });
});

describe('tamper guard', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-tamper-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  it('only resolves paths inside the install dir', () => {
    expect(tamperTarget(dir, 'video/a.bin')).toBe(path.join(dir, 'video', 'a.bin'));
    for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:/Windows/x', '', '.', 'a\0b']) expect(tamperTarget(dir, bad), bad).toBeNull();
  });
  it('is refused outside QA mode and changes nothing', () => {
    fs.writeFileSync(path.join(dir, 'a.bin'), 'abc');
    expect(tamperPack({ qa: false, installDir: dir, files: ['a.bin'] })).toMatchObject({ ok: false });
    expect(fs.readFileSync(path.join(dir, 'a.bin'), 'utf8')).toBe('abc');
  });
  it('appends one byte to the first non-manifest file', () => {
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{}');
    fs.writeFileSync(path.join(dir, 'a.bin'), 'abc');
    fs.writeFileSync(path.join(dir, 'b.bin'), 'xyz');
    const r = tamperPack({ qa: true, installDir: dir, files: ['manifest.json', 'a.bin', 'b.bin'] });
    expect(r).toEqual({ ok: true, file: 'a.bin' });
    expect(fs.readFileSync(path.join(dir, 'a.bin')).length).toBe(4);
    expect(fs.readFileSync(path.join(dir, 'b.bin'), 'utf8')).toBe('xyz');
    expect(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).toBe('{}');
  });
  it('never follows a listed path out of the folder', () => {
    const outside = path.join(path.dirname(dir), `outside-${path.basename(dir)}.bin`);
    fs.writeFileSync(outside, 'keep');
    try {
      const r = tamperPack({ qa: true, installDir: dir, files: ['manifest.json', `../${path.basename(outside)}`] });
      expect(r.ok).toBe(false);
      expect(fs.readFileSync(outside, 'utf8')).toBe('keep');
    } finally { fs.rmSync(outside, { force: true }); }
  });
  it('reports when there is nothing to tamper with', () => {
    expect(tamperPack({ qa: true, installDir: dir, files: ['manifest.json'] })).toMatchObject({ ok: false });
    expect(tamperPack({ qa: true, installDir: dir, files: ['missing.bin'] })).toMatchObject({ ok: false });
  });
});
