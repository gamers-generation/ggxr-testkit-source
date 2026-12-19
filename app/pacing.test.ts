// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { pacingMessage, pacingMismatch } from './pacing';

describe('pacingMismatch', () => {
  it('flags 120 measured on a 60 Hz display', () => {
    expect(pacingMismatch(119.99, 60)).toEqual({ measuredHz: 119.99, displayHz: 60 });
  });
  it('accepts matches within 2%', () => {
    expect(pacingMismatch(60.02, 60)).toBeNull();
    expect(pacingMismatch(119.99, 120)).toBeNull();
    expect(pacingMismatch(58.9, 60)).toBeNull();
    expect(pacingMismatch(58.7, 60)).not.toBeNull();
  });
  it('ignores unknown values', () => {
    expect(pacingMismatch(0, 60)).toBeNull();
    expect(pacingMismatch(60, 0)).toBeNull();
    expect(pacingMismatch(NaN, 60)).toBeNull();
  });
  it('builds a message with both rates and the fix', () => {
    const t = pacingMessage({ measuredHz: 119.99, displayHz: 60 });
    expect(t).toContain('measured 120 Hz');
    expect(t).toContain('this display 60 Hz');
    expect(t).toContain('main display');
  });
});
