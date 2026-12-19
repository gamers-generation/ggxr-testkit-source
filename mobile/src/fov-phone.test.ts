// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { PROFILES_KEY, ProfileStore } from './fov-phone';

const kv = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m };
};
const prof = { name: 'Pixel 9 main', imageW: 4080, imageH: 3072, cx: 2040, cy: 1536, focalPx: 3200, k1: -0.02, residualPx: 0.4 };

describe('ProfileStore', () => {
  it('saves and loads camera profiles in the desktop shape', () => {
    const s = kv();
    const st = new ProfileStore(s);
    expect(st.load()).toEqual([]);
    expect(st.save([prof])).toEqual([prof]);
    expect(new ProfileStore(s).load()).toEqual([prof]);
  });
  it('drops invalid and duplicate profiles, and survives corrupt storage', () => {
    const st = new ProfileStore(kv({ [PROFILES_KEY]: '{oops' }));
    expect(st.load()).toEqual([]);
    expect(st.save([prof, { ...prof }, { ...prof, focalPx: -1 } as typeof prof])).toEqual([prof]);
  });
});
