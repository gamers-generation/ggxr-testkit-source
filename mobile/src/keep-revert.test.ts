// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { KeepOrRevert, mustRevert } from './keep-revert';

function deps(ticks: number[] = []) {
  return { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>), onTick: (s: number) => ticks.push(s) };
}

describe('KeepOrRevert', () => {
  it('reverts after 15 s with no answer and ticks every second', async () => {
    vi.useFakeTimers();
    const ticks: number[] = [];
    const k = new KeepOrRevert(deps(ticks));
    vi.advanceTimersByTime(14_999);
    expect(k.settled).toBe(false);
    vi.advanceTimersByTime(1);
    await expect(k.result).resolves.toBe('reverted');
    expect(ticks).toEqual([15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(mustRevert('reverted')).toBe(true);
    vi.useRealTimers();
  });

  it('keep() stops the countdown and wins over a later timeout', async () => {
    vi.useFakeTimers();
    const k = new KeepOrRevert(deps(), 15);
    vi.advanceTimersByTime(5000);
    k.keep();
    vi.advanceTimersByTime(20_000);
    await expect(k.result).resolves.toBe('kept');
    expect(mustRevert('kept')).toBe(false);
    vi.useRealTimers();
  });

  it('revertNow() and cancel() settle once', async () => {
    vi.useFakeTimers();
    const a = new KeepOrRevert(deps(), 3);
    a.revertNow();
    a.keep();
    await expect(a.result).resolves.toBe('reverted-by-user');
    const b = new KeepOrRevert(deps(), 3);
    b.cancel();
    vi.advanceTimersByTime(5000);
    await expect(b.result).resolves.toBe('cancelled');
    expect(mustRevert('cancelled')).toBe(false);
    vi.useRealTimers();
  });

  it('clamps a silly duration to at least 1 s', async () => {
    vi.useFakeTimers();
    const k = new KeepOrRevert(deps(), 0);
    vi.advanceTimersByTime(1000);
    await expect(k.result).resolves.toBe('reverted');
    vi.useRealTimers();
  });
});
