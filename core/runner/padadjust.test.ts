// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { ParamSpec } from '../types';
import { adjustable, adjustIndex, adjustNumber, adjustParam, describeParam, wrapIndex } from './padadjust';

const num: ParamSpec = { key: 'n', label: 'Size', type: 'number', default: 10, min: 0, max: 20, step: 0.5 };
const sel: ParamSpec = { key: 's', label: 'Mode', type: 'select', default: 'a', options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }, { value: 'c', label: 'Gamma' }] };
const bool: ParamSpec = { key: 'b', label: 'Grid', type: 'boolean', default: false };

describe('padadjust', () => {
  it('numbers step, clamp and avoid float noise', () => {
    expect(adjustParam(num, 10, 1)).toBe(10.5);
    expect(adjustParam(num, 10, -3)).toBe(8.5);
    expect(adjustParam(num, 19.8, 5)).toBe(20);
    expect(adjustParam(num, 0.2, -5)).toBe(0);
    expect(adjustNumber(0.1, 2, undefined, undefined, 0.1)).toBe(0.3);
    expect(adjustNumber(5, 1, 0, 200)).toBe(7); // default step: 1% of the range (2)
  });
  it('selects move through options without wrapping; booleans follow the direction', () => {
    expect(adjustParam(sel, 'a', 1)).toBe('b');
    expect(adjustParam(sel, 'c', 1)).toBe('c');
    expect(adjustParam(sel, 'b', -5)).toBe('a');
    expect(adjustParam(bool, false, 1)).toBe(true);
    expect(adjustParam(bool, true, -1)).toBe(false);
  });
  it('unsupported types and zero steps leave the value alone', () => {
    expect(adjustParam({ key: 'c', label: 'C', type: 'color', default: '#000000' }, '#123456', 3)).toBe('#123456');
    expect(adjustParam(num, 7, 0)).toBe(7);
    expect(adjustable([num, sel, bool, { key: 't', label: 'T', type: 'text', default: '' }]).map((s) => s.key)).toEqual(['n', 's', 'b']);
    expect(adjustable(undefined)).toEqual([]);
  });
  it('describes a value for the HUD and wraps focus', () => {
    expect(describeParam(sel, 'b')).toBe('Mode: Beta');
    expect(describeParam(bool, true)).toBe('Grid: on');
    expect(describeParam(num, 12)).toBe('Size: 12');
    expect(wrapIndex(0, -1, 3)).toBe(2);
    expect(wrapIndex(2, 1, 3)).toBe(0);
    expect(wrapIndex(0, 1, 0)).toBe(0);
    expect(adjustIndex(1, 9, 3)).toBe(2);
  });
});
