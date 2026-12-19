// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { cornerCss, fmtElapsed, slateParams, slateTotalMs, SLATE_HOLD_SEC } from './overlay';

describe('overlay helpers', () => {
  it('formats elapsed time as mm:ss.t', () => {
    expect(fmtElapsed(0)).toBe('00:00.0');
    expect(fmtElapsed(-500)).toBe('00:00.0');
    expect(fmtElapsed(3456)).toBe('00:03.4');
    expect(fmtElapsed(61_950)).toBe('01:01.9');
    expect(fmtElapsed(600_000)).toBe('10:00.0');
  });
  it('places the box in a corner', () => {
    expect(cornerCss('tl')).toBe('top:12px;left:12px');
    expect(cornerCss('br', 8)).toBe('bottom:8px;right:8px');
    expect(cornerCss('tr')).toContain('right:12px');
    expect(cornerCss('bl')).toContain('bottom:12px');
  });
  it('totals the slate time (countdown + hold)', () => {
    expect(slateTotalMs(undefined)).toBe(0);
    expect(slateTotalMs({ flash: true, beep: true, countdownSec: 3, label: 'x' })).toBe((3 + SLATE_HOLD_SEC) * 1000);
    expect(slateTotalMs({ flash: true, beep: true, countdownSec: 0, label: 'x' })).toBe(SLATE_HOLD_SEC * 1000);
    expect(slateTotalMs({ flash: true, beep: true, countdownSec: 99, label: 'x' })).toBe((10 + SLATE_HOLD_SEC) * 1000);
  });
  it('maps slate options to sync-slate params', () => {
    expect(slateParams({ flash: false, beep: true, countdownSec: 2, label: 'A' })).toMatchObject({ countdownSec: 2, label: 'A', flash: false, beep: true, holdSec: SLATE_HOLD_SEC });
  });
});
