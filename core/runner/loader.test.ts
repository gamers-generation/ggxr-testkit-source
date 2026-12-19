// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { buildRegistry } from './loader';
import { defaultParams } from './params';

const mod = (tag: string) => async () => ({ default: { mount() {}, unmount() {}, tag } });
const K = (group: string, id: string) => `../tests/${group}/${id}/manifest.json`;
const I = (group: string, id: string) => `../tests/${group}/${id}/index.ts`;

describe('buildRegistry', () => {
  it('pairs manifests with modules and sorts by category then title', async () => {
    const manifests = {
      [K('static', 'b-test')]: { id: 'b-test', title: 'Zeta', category: 'pixel' },
      [K('static', 'a-test')]: { id: 'a-test', title: 'Alpha', category: 'pixel' },
      [K('motion', 'm-test')]: { id: 'm-test', title: 'Motion', category: 'motion' },
    };
    const modules = {
      [I('static', 'b-test')]: mod('b'),
      [I('static', 'a-test')]: mod('a'),
      [I('motion', 'm-test')]: mod('m'),
    };
    const reg = buildRegistry(manifests, modules, 'local', () => {});
    expect(reg.map((e) => e.manifest.id)).toEqual(['m-test', 'a-test', 'b-test']);
    const loaded = (await reg[1].load()) as unknown as { tag: string };
    expect(loaded.tag).toBe('a');
  });

  it('skips invalid manifests with a warning', () => {
    const warnings: string[] = [];
    const manifests = {
      [K('static', 'ok')]: { id: 'ok', title: 'Ok', category: 'pixel' },
      [K('static', 'no-title')]: { id: 'no-title', category: 'pixel' },
      [K('static', 'no-cat')]: { id: 'no-cat', title: 'x' },
      [K('static', 'wrong-folder')]: { id: 'something-else', title: 'x', category: 'pixel' },
      [K('static', 'null')]: null,
      [K('static', 'no-module')]: { id: 'no-module', title: 'x', category: 'pixel' },
    };
    const modules = {
      [I('static', 'ok')]: mod('ok'),
      [I('static', 'no-title')]: mod('x'),
      [I('static', 'no-cat')]: mod('x'),
      [I('static', 'wrong-folder')]: mod('x'),
    };
    const reg = buildRegistry(manifests, modules, 'local', (m) => warnings.push(m));
    expect(reg.map((e) => e.manifest.id)).toEqual(['ok']);
    expect(warnings).toHaveLength(5);
  });

  it('rejects duplicate ids (first wins)', () => {
    const warnings: string[] = [];
    const manifests = {
      [K('optics', 'dup')]: { id: 'dup', title: 'One', category: 'optics' },
      [K('static', 'dup')]: { id: 'dup', title: 'Two', category: 'pixel' },
    };
    const modules = { [I('optics', 'dup')]: mod('1'), [I('static', 'dup')]: mod('2') };
    const reg = buildRegistry(manifests, modules, 'local', (m) => warnings.push(m));
    expect(reg).toHaveLength(1);
    expect(warnings.some((w) => w.includes('duplicate'))).toBe(true);
  });

  it('drops local-only tests from the public flavour but keeps them in local', () => {
    const manifests = {
      [K('media', 'mv')]: { id: 'mv', title: 'MV', category: 'media', flavor: 'local' },
      [K('static', 'pub')]: { id: 'pub', title: 'Pub', category: 'pixel', flavor: 'both' },
    };
    const modules = { [I('media', 'mv')]: mod('mv'), [I('static', 'pub')]: mod('pub') };
    expect(buildRegistry(manifests, modules, 'public', () => {}).map((e) => e.manifest.id)).toEqual(['pub']);
    expect(buildRegistry(manifests, modules, 'local', () => {})).toHaveLength(2);
  });

  it("still reads the legacy flavor 'private' on a manifest as local-only", () => {
    const manifests = { [K('media', 'old')]: { id: 'old', title: 'Old', category: 'media', flavor: 'private' } };
    const modules = { [I('media', 'old')]: mod('old') };
    expect(buildRegistry(manifests, modules, 'public', () => {})).toHaveLength(0);
    expect(buildRegistry(manifests, modules, 'local', () => {})).toHaveLength(1);
  });

  it('load() rejects when the module has no default TestModule', async () => {
    const manifests = { [K('static', 'x')]: { id: 'x', title: 'X', category: 'pixel' } };
    const reg = buildRegistry(manifests, { [I('static', 'x')]: async () => ({}) }, 'local', () => {});
    await expect(reg[0].load()).rejects.toThrow(/default-exported/);
  });
});


describe('suites', () => {
  const base = () => ({
    manifests: {
      [K('static', 'a')]: { id: 'a', title: 'A', category: 'pixel' },
      [K('static', 'b')]: { id: 'b', title: 'B', category: 'pixel', needs: ['flash'] },
      [K('static', 'c')]: { id: 'c', title: 'C', category: 'pixel' },
      [K('suites', 's1')]: { id: 's1', title: 'Suite 1', category: 'pixel', views: ['a', 'b'] },
    } as Record<string, unknown>,
    modules: { [I('static', 'a')]: mod('a'), [I('static', 'b')]: mod('b'), [I('static', 'c')]: mod('c') },
  });

  it('accepts a suite without index.ts, hides its views and keeps them loadable by id', async () => {
    const { manifests, modules } = base();
    const reg = buildRegistry(manifests, modules, 'local', () => {});
    const byId = new Map(reg.map((e) => [e.manifest.id, e]));
    expect(byId.get('s1')?.hidden).toBe(false);
    expect(byId.get('s1')?.manifest.views).toEqual(['a', 'b']);
    expect(byId.get('a')).toMatchObject({ hidden: true, parentSuite: 's1' });
    expect(byId.get('b')).toMatchObject({ hidden: true, parentSuite: 's1' });
    expect(byId.get('c')).toMatchObject({ hidden: false });
    expect(((await byId.get('a')!.load()) as unknown as { tag: string }).tag).toBe('a');
    await expect(byId.get('s1')!.load()).rejects.toThrow(/suite/);
  });

  it('drops views that do not exist (warning) and removes a suite left with none', () => {
    const w: string[] = [];
    const { manifests, modules } = base();
    manifests[K('suites', 's2')] = { id: 's2', title: 'S2', category: 'pixel', views: ['nope'] };
    manifests[K('suites', 's1')] = { id: 's1', title: 'Suite 1', category: 'pixel', views: ['a', 'ghost'] };
    const reg = buildRegistry(manifests, modules, 'local', (m) => w.push(m));
    expect(reg.find((e) => e.manifest.id === 's1')?.manifest.views).toEqual(['a']);
    expect(reg.some((e) => e.manifest.id === 's2')).toBe(false);
    expect(w.some((m) => m.includes('"ghost" does not exist'))).toBe(true);
    expect(w.some((m) => m.includes('"s2" has no usable views'))).toBe(true);
  });

  it('forbids nested suites', () => {
    const w: string[] = [];
    const { manifests, modules } = base();
    manifests[K('suites', 's0')] = { id: 's0', title: 'Outer', category: 'pixel', views: ['s1', 'c'] };
    const reg = buildRegistry(manifests, modules, 'local', (m) => w.push(m));
    expect(reg.find((e) => e.manifest.id === 's0')?.manifest.views).toEqual(['c']);
    expect(reg.find((e) => e.manifest.id === 's1')?.hidden).toBe(false);
    expect(w.some((m) => m.includes('no nesting'))).toBe(true);
  });

  it('a test can be in only one suite (first suite id wins)', () => {
    const w: string[] = [];
    const { manifests, modules } = base();
    manifests[K('suites', 's0')] = { id: 's0', title: 'Zero', category: 'pixel', views: ['a', 'c'] };
    const reg = buildRegistry(manifests, modules, 'local', (m) => w.push(m));
    expect(reg.find((e) => e.manifest.id === 's0')?.manifest.views).toEqual(['a', 'c']);
    expect(reg.find((e) => e.manifest.id === 's1')?.manifest.views).toEqual(['b']);
    expect(reg.find((e) => e.manifest.id === 'a')?.parentSuite).toBe('s0');
    expect(w.some((m) => m.includes('already in suite "s0"'))).toBe(true);
  });

  it('a view removed by the public flavour is dropped silently', () => {
    const w: string[] = [];
    const { manifests, modules } = base();
    manifests[K('static', 'b')] = { id: 'b', title: 'B', category: 'pixel', flavor: 'local' };
    const reg = buildRegistry(manifests, modules, 'public', (m) => w.push(m));
    expect(reg.find((e) => e.manifest.id === 's1')?.manifest.views).toEqual(['a']);
    expect(w).toEqual([]);
  });

  it('rejects malformed views', () => {
    const w: string[] = [];
    const { manifests, modules } = base();
    manifests[K('suites', 's3')] = { id: 's3', title: 'S3', category: 'pixel', views: 'a' };
    const reg = buildRegistry(manifests, modules, 'local', (m) => w.push(m));
    expect(reg.some((e) => e.manifest.id === 's3')).toBe(false);
  });
});

describe('defaultParams', () => {
  it('collects defaults from specs', () => {
    expect(
      defaultParams([
        { key: 'color', label: 'C', type: 'color', default: '#ff0000' },
        { key: 'n', label: 'N', type: 'number', default: 3 },
      ]),
    ).toEqual({ color: '#ff0000', n: 3 });
    expect(defaultParams(undefined)).toEqual({});
  });
});
