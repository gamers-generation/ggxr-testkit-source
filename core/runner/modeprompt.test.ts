// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { modePromptKey, modePromptPad, promptText, secondsLeft } from './modeprompt';
import type { ModePrompt } from '../../app/shared';

const p: ModePrompt = {
  displayId: 3, from: { w: 1920, h: 1080, hz: 60, bpp: 32 }, to: { w: 1920, h: 1080, hz: 120, bpp: 32 },
  deadlineWallMs: 100_000, totalSec: 15, label: 'VITURE Beast', hotkey: true,
};

describe('mode prompt keys', () => {
  it('Enter keeps, Esc reverts, others do nothing', () => {
    expect(modePromptKey('Enter')).toBe('keep');
    expect(modePromptKey('Escape')).toBe('revert');
    expect(modePromptKey('y')).toBeNull();
    expect(modePromptKey(' ')).toBeNull();
  });
  it('controller A keeps, B reverts, the rest is swallowed', () => {
    expect(modePromptPad(['ok'])).toEqual(['keep']);
    expect(modePromptPad(['back'])).toEqual(['revert']);
    expect(modePromptPad(['y'])).toEqual(['revert']);
    expect(modePromptPad(['left', 'x', 'lb', 'start'])).toEqual([]);
    expect(modePromptPad(['ok', 'back'])).toEqual(['keep', 'revert']);
  });
});

describe('mode prompt text', () => {
  it('counts down in whole seconds, rounding up', () => {
    expect(secondsLeft(100_000, 85_000)).toBe(15);
    expect(secondsLeft(100_000, 99_001)).toBe(1);
    expect(secondsLeft(100_000, 100_000)).toBe(0);
    expect(secondsLeft(100_000, 120_000)).toBe(0);
  });
  it('shows the new and the old mode and the hotkey only when registered', () => {
    const t = promptText(p, 88_000);
    expect(t.now).toBe('1920×1080 @ 120 Hz');
    expect(t.was).toBe('Was 1920×1080 @ 60 Hz');
    expect(t.countdown).toBe('Going back in 12 s');
    expect(t.hint).toContain('Ctrl+Shift+F12');
    expect(promptText({ ...p, hotkey: false }, 88_000).hint).not.toContain('F12');
    expect(promptText(p, 100_000).countdown).toBe('Going back now');
  });
});
