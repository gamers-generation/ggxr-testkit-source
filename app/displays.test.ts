// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { pickDefaultDisplay } from './displays';

describe('pickDefaultDisplay', () => {
  it('returns null for no displays', () => {
    expect(pickDefaultDisplay([], 1)).toBeNull();
  });
  it('uses the primary when it is the only display', () => {
    expect(pickDefaultDisplay([{ id: 7 }], 7)).toBe(7);
  });
  it('picks the first non-primary display', () => {
    expect(pickDefaultDisplay([{ id: 1 }, { id: 2 }, { id: 3 }], 1)).toBe(2);
    expect(pickDefaultDisplay([{ id: 2 }, { id: 1 }, { id: 3 }], 1)).toBe(2);
  });
  it('falls back to the first display if primary id is unknown', () => {
    expect(pickDefaultDisplay([{ id: 4 }], 99)).toBe(4);
  });
});

describe('pickDefaultDisplay with identities', () => {
  it('prefers known XR glasses over any non-primary display', () => {
    const list = [{ id: 1 }, { id: 2 }, { id: 3, identity: { isKnownXrGlasses: true } }];
    expect(pickDefaultDisplay(list, 1)).toBe(3);
  });
  it('prefers glasses even when they are the primary', () => {
    const list = [{ id: 1, identity: { isKnownXrGlasses: true } }, { id: 2 }];
    expect(pickDefaultDisplay(list, 1)).toBe(1);
  });
  it('ignores identities that are not glasses', () => {
    const list = [{ id: 1 }, { id: 2, identity: { isKnownXrGlasses: false } }, { id: 3 }];
    expect(pickDefaultDisplay(list, 1)).toBe(2);
  });
});
