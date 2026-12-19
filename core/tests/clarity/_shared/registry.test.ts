// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import { buildRegistry } from '../../../runner/loader';

describe('clarity plug-ins are discoverable by the loader', () => {
  const manifests = import.meta.glob('../*/manifest.json', { eager: true, import: 'default' });
  const modules = import.meta.glob('../*/index.ts');
  it('registers all 6 tests with unique ids, category clarity and a TestModule', async () => {
    const warns: string[] = [];
    const reg = buildRegistry(manifests, modules as Record<string, () => Promise<unknown>>, 'public', (m) => warns.push(m));
    expect(warns).toEqual([]);
    expect(reg.map((e) => e.manifest.id).sort()).toEqual(
      ['chart-native', 'chromatic-aberration', 'edge-sharpness', 'geometry', 'line-pairs', 'text-clarity']);
    for (const e of reg) {
      expect(e.manifest.category).toBe('clarity');
      const m = await e.load();
      expect(typeof m.mount).toBe('function');
      expect(typeof m.unmount).toBe('function');
    }
  });
});
