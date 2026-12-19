// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { matchIdentities, type MatchCandidate, type MatchDisplay } from './display-match';
import { formatReportedSize, pickerName } from './display-name';
import { deviceKey, emptyStore, parseStore, upsertDevice } from './devices';

const disp = (id: number, label: string, w: number, h: number, internal = false): MatchDisplay => ({ id, label, pixels: { width: w, height: h }, internal });
const cand = (model: string, w: number, h: number, internal = false): MatchCandidate => ({ identity: { model, productCode: `X${model}`, nativeMode: { width: w, height: h, hz: 60 } }, internal });

describe('matchIdentities', () => {
  it('matches by model name vs label', () => {
    const m = matchIdentities([disp(1, 'S90D', 3840, 2160), disp(2, 'VITURE Beast', 1920, 1080)], [cand('VITURE Beast', 1920, 1080), cand('S90D', 3840, 2160)]);
    expect(m.get(1)?.model).toBe('S90D');
    expect(m.get(2)?.model).toBe('VITURE Beast');
  });
  it('falls back to native resolution (also rotated) when labels are generic', () => {
    const m = matchIdentities([disp(1, 'Generic PnP Monitor', 3840, 2160), disp(2, 'Generic PnP Monitor', 1080, 1920)], [cand('AAA', 3840, 2160), cand('BBB', 1920, 1080)]);
    expect(m.get(1)?.model).toBe('AAA');
    expect(m.get(2)?.model).toBe('BBB');
  });
  it('leaves ambiguous displays unmatched', () => {
    const m = matchIdentities([disp(1, 'Monitor', 1920, 1080), disp(2, 'Monitor', 1920, 1080)], [cand('AAA', 1920, 1080), cand('BBB', 1920, 1080)]);
    expect(m.size).toBe(0);
  });
  it('uses the internal flag last', () => {
    const m = matchIdentities([disp(1, 'Monitor', 2560, 1600, true), disp(2, 'Monitor', 1920, 1080)], [cand('LAPTOP', 0, 0, true)]);
    expect(m.get(1)?.model).toBe('LAPTOP');
    expect(m.has(2)).toBe(false);
  });
  it('does not assign one identity to two displays', () => {
    const m = matchIdentities([disp(1, 'Monitor', 1920, 1080), disp(2, 'Monitor', 1920, 1080)], [cand('ONLY', 1920, 1080)]);
    expect(m.size).toBe(0);
  });
  it('handles empty input', () => {
    expect(matchIdentities([], []).size).toBe(0);
  });
});

describe('display names', () => {
  it('formats the picker name', () => {
    expect(pickerName('Display 2', { makerName: 'VITURE', model: 'VITURE Beast', productCode: 'VIT0120' })).toBe('VITURE Beast (VIT0120)');
    expect(pickerName('x', { makerName: 'Samsung', model: 'S90D', productCode: 'SAM74FA' })).toBe('Samsung S90D (SAM74FA)');
    expect(pickerName('x', { makerCode: 'ZZZ', productCode: 'ZZZ0001' })).toBe('ZZZ (ZZZ0001)');
    expect(pickerName('Display 2')).toBe('Display 2');
  });
  it('formats the reported size', () => {
    expect(formatReportedSize({ w: 34, h: 20 })).toBe('34 × 20 cm (13.4 × 7.9 in, 15.5" diag)');
  });
});

describe('devices store', () => {
  it('upserts and keeps firstSeen', () => {
    const id = { productCode: 'VIT0120', serialMasked: '••34', model: 'x' };
    let s = upsertDevice(emptyStore(), id, '2026-01-01T00:00:00Z');
    s = upsertDevice(s, id, '2026-02-01T00:00:00Z');
    const rec = s.devices[deviceKey(id)!];
    expect(rec.firstSeen).toBe('2026-01-01T00:00:00Z');
    expect(rec.lastSeen).toBe('2026-02-01T00:00:00Z');
    expect(Object.keys(s.devices)).toEqual(['VIT0120|••34']);
  });
  it('ignores identities without a product code and bad files', () => {
    expect(Object.keys(upsertDevice(emptyStore(), { model: 'x' }, 'now').devices)).toHaveLength(0);
    expect(parseStore('not json')).toEqual(emptyStore());
  });
});
