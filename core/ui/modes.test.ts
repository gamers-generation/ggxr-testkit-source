// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { modeEntryData, modeOptionGroups, modeValue, outcomeMessage, pickMeasuredHz } from './modes';
import type { DisplayMode, ModeOutcome } from '../../app/shared';

const m = (w: number, h: number, hz: number): DisplayMode => ({ w, h, hz, bpp: 32 });
const out = (extra: Partial<ModeOutcome> = {}): ModeOutcome => ({ displayId: 2, from: m(1920, 1080, 60), to: m(1920, 1080, 120), kept: true, reason: 'keep', ...extra });

describe('modeOptionGroups', () => {
  it('groups by resolution and marks the current mode', () => {
    const g = modeOptionGroups([m(2560, 1440, 60), m(1920, 1080, 120), m(1920, 1080, 60)], m(1920, 1080, 60));
    expect(g.map((x) => x.label)).toEqual(['2560×1440', '1920×1080']);
    expect(g[1].options.map((o) => o.label)).toEqual(['120 Hz', '60 Hz (current)']);
    expect(g[1].options[1].value).toBe(modeValue(m(1920, 1080, 60)));
  });
  it('no current mode in the list marks nothing', () => {
    expect(modeOptionGroups([m(1920, 1080, 60)], m(1920, 1080, 59)).flatMap((x) => x.options).some((o) => o.current)).toBe(false);
  });
});

describe('modeEntryData', () => {
  it('matches the scorecard ModeResult shape', () => {
    expect(modeEntryData(out(), 119.98)).toEqual({ from: { w: 1920, h: 1080, hz: 60 }, to: { w: 1920, h: 1080, hz: 120 }, kept: true, measuredHz: 119.98 });
    expect(modeEntryData(out({ kept: false }))).toEqual({ from: { w: 1920, h: 1080, hz: 60 }, to: { w: 1920, h: 1080, hz: 120 }, kept: false });
  });
});

describe('pickMeasuredHz', () => {
  const last = { hz: 119.9837, at: 10_000, displayId: 2 };
  it('uses a recent sample taken after the change', () => { expect(pickMeasuredHz(last, 2, 5_000, 12_000)).toBe(119.98); });
  it('ignores samples from before the change, other displays, and stale ones', () => {
    expect(pickMeasuredHz(last, 2, 9_000, 12_000)).toBeUndefined();
    expect(pickMeasuredHz(last, 3, 5_000, 12_000)).toBeUndefined();
    expect(pickMeasuredHz(last, 2, 5_000, 20_000)).toBeUndefined();
    expect(pickMeasuredHz(null, 2, 0, 1)).toBeUndefined();
  });
});

describe('outcomeMessage', () => {
  it('says what happened in plain words', () => {
    expect(outcomeMessage(out())).toBe('Kept 1920×1080 @ 120 Hz.');
    expect(outcomeMessage(out({ kept: false, reason: 'timeout' }))).toMatch(/No answer in time/);
    expect(outcomeMessage(out({ kept: false, reason: 'revert' }))).toBe('Went back to 1920×1080 @ 60 Hz.');
    expect(outcomeMessage(out({ kept: false, reason: 'display-lost' }))).toMatch(/disconnected/);
  });
});
