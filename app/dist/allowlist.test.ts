// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { isAllowedUrl } from './allowlist';
import { parseDistBase, resolveDist, DIST } from './config';

describe('isAllowedUrl', () => {
  it('allows https on the four GitHub hosts only', () => {
    for (const h of ['api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']) {
      expect(isAllowedUrl(`https://${h}/x`)).toBe(true);
    }
    expect(isAllowedUrl('http://api.github.com/x')).toBe(false);
    expect(isAllowedUrl('https://example.com/x')).toBe(false);
    expect(isAllowedUrl('https://github.com.evil.test/x')).toBe(false);
    expect(isAllowedUrl('https://evilgithub.com/x')).toBe(false);
    expect(isAllowedUrl('https://raw.githubusercontent.com/x')).toBe(false);
    expect(isAllowedUrl('https://github.com:8443/x')).toBe(false);
    expect(isAllowedUrl('https://user:pw@github.com/x')).toBe(false);
    expect(isAllowedUrl('ftp://github.com/x')).toBe(false);
    expect(isAllowedUrl('not a url')).toBe(false);
  });
  it('a loopback base allows only that exact origin, and no GitHub', () => {
    const base = 'http://127.0.0.1:5555';
    expect(isAllowedUrl('http://127.0.0.1:5555/repos/a', base)).toBe(true);
    expect(isAllowedUrl('http://127.0.0.1:5556/repos/a', base)).toBe(false);
    expect(isAllowedUrl('http://localhost:5555/repos/a', base)).toBe(false);
    expect(isAllowedUrl('https://api.github.com/repos', base)).toBe(false);
  });
});

describe('parseDistBase', () => {
  it('accepts loopback hosts', () => {
    expect(parseDistBase(['--ggxr-dist-base=http://127.0.0.1:4000']).base).toBe('http://127.0.0.1:4000');
    expect(parseDistBase(['--ggxr-dist-base=http://localhost:4000/x']).base).toBe('http://localhost:4000');
    expect(parseDistBase(['--ggxr-dist-base=http://[::1]:4000']).base).toBe('http://[::1]:4000');
  });
  it('ignores anything else with a warning', () => {
    for (const bad of ['http://192.168.1.5:4000', 'https://github.com', 'ftp://127.0.0.1', 'nonsense', 'http://user:pw@127.0.0.1:1']) {
      const r = parseDistBase([`--ggxr-dist-base=${bad}`]);
      expect(r.base).toBeNull();
      expect(r.warnings.length).toBe(1);
    }
    expect(parseDistBase([])).toEqual({ base: null, warnings: [] });
  });
});

describe('resolveDist', () => {
  it('uses the real owner from dist.config.json against api.github.com', () => {
    expect(DIST.owner).toBe('gamers-generation');
    expect(resolveDist([])).toMatchObject({ configured: true, owner: 'gamers-generation', base: null, apiBase: 'https://api.github.com' });
  });
  it('is not set up without an owner', () => {
    const r = resolveDist([], { owner: '', appRepo: 'a', packsRepo: 'b' });
    expect(r.configured).toBe(false);
    expect(r.apiBase).toBe('https://api.github.com');
  });
  it('uses the QA owner and the loopback API with the override, whatever the real owner is', () => {
    const r = resolveDist(['--ggxr-dist-base=http://127.0.0.1:4000']);
    expect(r).toMatchObject({ configured: true, owner: 'ggtest', apiBase: 'http://127.0.0.1:4000' });
    expect(resolveDist(['--ggxr-dist-base=http://127.0.0.1:4000'], { owner: '', appRepo: 'a', packsRepo: 'b' }).owner).toBe('ggtest');
    expect(resolveDist([], { owner: 'someone', appRepo: 'a', packsRepo: 'b' })).toMatchObject({ configured: true, owner: 'someone' });
  });
});
