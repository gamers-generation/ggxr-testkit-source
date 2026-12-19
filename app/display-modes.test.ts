// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { dedupeModes, describeChangeCode, findListedMode, fmtMode, groupModes, isGdiName, matchDevice, type GdiDevice, type RawMode } from './display-modes-logic';
import { ModeController, type DriverOutcome, type ModeClock, type ModeDriver } from './mode-controller';
import type { DisplayMode, ModeOutcome, ModePrompt } from './shared';

const raw = (w: number, h: number, hz: number, bpp = 32, flags = 0): RawMode => ({ w, h, hz, bpp, flags });
const dev = (name: string, x: number, y: number, w: number, h: number, extra: Partial<GdiDevice> = {}): GdiDevice =>
  ({ name, primary: false, x, y, w, h, hz: 60, bpp: 32, orient: 0, modes: [], ...extra });

describe('dedupeModes', () => {
  it('keeps 32 bpp only, drops interlaced and hz 0/1, dedupes and sorts', () => {
    const list = dedupeModes([
      raw(1920, 1080, 60), raw(1920, 1080, 60), raw(1920, 1080, 60, 16), raw(1920, 1080, 120), raw(2560, 1440, 60),
      raw(1920, 1080, 60, 32, 2), raw(1280, 720, 0), raw(1280, 720, 1), raw(1280, 720, 60), raw(1280, 720, 24, 8),
    ]);
    expect(list.map((m) => `${m.w}x${m.h}@${m.hz}`)).toEqual(['2560x1440@60', '1920x1080@120', '1920x1080@60', '1280x720@60']);
  });
  it('groups by resolution in order', () => {
    const groups = groupModes(dedupeModes([raw(1920, 1080, 60), raw(1920, 1080, 120), raw(1280, 720, 60)]));
    expect(groups.map((g) => [g.key, g.modes.map((m) => m.hz)])).toEqual([['1920×1080', [120, 60]], ['1280×720', [60]]]);
  });
});

describe('findListedMode', () => {
  const listed = dedupeModes([raw(1920, 1080, 60), raw(1920, 1080, 120)]);
  it('accepts a listed mode (bpp defaults to 32)', () => {
    expect(findListedMode(listed, { w: 1920, h: 1080, hz: 120 })).toEqual({ w: 1920, h: 1080, hz: 120, bpp: 32 });
  });
  it('rejects unlisted, malformed and wrong-type input', () => {
    expect(findListedMode(listed, { w: 1920, h: 1080, hz: 144 })).toBeNull();
    expect(findListedMode(listed, { w: 1920, h: 1080, hz: 120, bpp: 16 })).toBeNull();
    expect(findListedMode(listed, { w: '1920', h: 1080, hz: 120 })).toBeNull();
    expect(findListedMode(listed, null)).toBeNull();
    expect(findListedMode(listed, 'x')).toBeNull();
    expect(findListedMode(listed, { w: NaN, h: 1080, hz: 120 })).toBeNull();
  });
});

describe('isGdiName', () => {
  it('only accepts \\\\.\\DISPLAYn', () => {
    expect(isGdiName('\\\\.\\DISPLAY2')).toBe(true);
    expect(isGdiName('\\\\.\\DISPLAY2\'; calc')).toBe(false);
    expect(isGdiName('DISPLAY2')).toBe(false);
    expect(isGdiName(5)).toBe(false);
  });
});

describe('matchDevice', () => {
  const a = dev('\\\\.\\DISPLAY1', 0, 0, 2560, 1440);
  const b = dev('\\\\.\\DISPLAY2', 2560, 0, 1920, 1080);
  const c = dev('\\\\.\\DISPLAY3', 4480, 0, 1920, 1080);
  it('matches by position and size', () => {
    expect(matchDevice([a, b, c], { x: 4480, y: 0, w: 1920, h: 1080 }, 3)).toEqual({ ok: true, device: c });
  });
  it('falls back to a unique size', () => {
    expect(matchDevice([a, b], { x: 99, y: 99, w: 1920, h: 1080 }, 2)).toEqual({ ok: true, device: b });
  });
  it('does not guess between two equal sizes', () => {
    const r = matchDevice([a, b, c], { x: 1, y: 1, w: 1920, h: 1080 }, 3);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Could not match/);
  });
  it('single display, single device', () => {
    expect(matchDevice([a], { x: 5, y: 5, w: 1, h: 1 }, 1).ok).toBe(true);
    expect(matchDevice([a, b], { x: 5, y: 5, w: 1, h: 1 }, 1).ok).toBe(false);
  });
  it('errors with no devices', () => { expect(matchDevice([], { x: 0, y: 0, w: 1, h: 1 }, 1).ok).toBe(false); });
});

describe('describeChangeCode', () => {
  it('uses plain words', () => {
    expect(describeChangeCode(0)).toMatch(/applied/);
    expect(describeChangeCode(-2)).toMatch(/does not support/);
    expect(describeChangeCode(1)).toMatch(/restart/);
    expect(describeChangeCode(-77)).toMatch(/unknown/);
    expect(fmtMode({ w: 1920, h: 1080, hz: 119.998 })).toBe('1920×1080 @ 119.998 Hz');
  });
});

// ---- controller -------------------------------------------------------------------------------------------------------

const M60: DisplayMode = { w: 1920, h: 1080, hz: 60, bpp: 32 };
const M120: DisplayMode = { w: 1920, h: 1080, hz: 120, bpp: 32 };
const M90: DisplayMode = { w: 1920, h: 1080, hz: 90, bpp: 32 };

function rig(opts: { applyOk?: boolean; revertNow?: DisplayMode | null; revertThrows?: boolean } = {}) {
  let t = 1_000_000;
  const timers: { at: number; fn: () => void; id: number; live: boolean }[] = [];
  let seq = 0;
  const clock: ModeClock = {
    now: () => t,
    setTimeout: (fn, ms) => { const e = { at: t + ms, fn, id: ++seq, live: true }; timers.push(e); return e; },
    clearTimeout: (h) => { if (h) (h as { live: boolean }).live = false; },
  };
  const log = { applies: [] as DisplayMode[], reverts: [] as string[], prompts: [] as (ModePrompt | null)[], outcomes: [] as ModeOutcome[], changed: [] as number[], refits: 0 };
  const driver: ModeDriver = {
    async apply(_d, to): Promise<DriverOutcome> { log.applies.push(to); return opts.applyOk === false ? { ok: false, text: 'The display or driver does not support this mode.', now: M60 } : { ok: true, text: 'ok', now: to }; },
    async revert(d, expect): Promise<DriverOutcome> {
      log.reverts.push(d);
      if (opts.revertThrows) throw new Error('powershell died');
      return { ok: true, text: 'ok', now: opts.revertNow === undefined ? expect : opts.revertNow };
    },
  };
  const ctl = new ModeController(driver, {
    prompt: (_id, p) => log.prompts.push(p), outcome: (o) => log.outcomes.push(o), changed: (n) => log.changed.push(n), refit: () => { log.refits++; },
  }, clock);
  const advance = async (ms: number): Promise<void> => {
    t += ms;
    for (const e of [...timers]) if (e.live && e.at <= t) { e.live = false; e.fn(); }
    await new Promise((r) => setTimeout(r, 0));
  };
  return { ctl, log, advance };
}

describe('ModeController', () => {
  it('apply starts a 15 s countdown and shows the prompt', async () => {
    const { ctl, log } = rig();
    const r = await ctl.apply(7, '\\\\.\\DISPLAY2', 'Glasses', M60, M120);
    expect(r).toEqual({ ok: true });
    expect(ctl.isPending(7)).toBe(true);
    expect(log.prompts[0]).toMatchObject({ displayId: 7, from: M60, to: M120, totalSec: 15, deadlineWallMs: 1_015_000, label: 'Glasses' });
    expect(log.changed.at(-1)).toBe(1);
  });
  it('a failed apply changes nothing', async () => {
    const { ctl, log } = rig({ applyOk: false });
    const r = await ctl.apply(7, 'd', 'x', M60, M120);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/does not support/);
    expect(ctl.isChanged(7)).toBe(false);
    expect(log.prompts).toEqual([]);
  });
  it('no answer for 15 s reverts', async () => {
    const { ctl, log, advance } = rig();
    await ctl.apply(7, 'd', 'x', M60, M120);
    await advance(14_000);
    expect(log.reverts).toEqual([]);
    await advance(1_000);
    expect(log.reverts).toEqual(['d']);
    expect(log.outcomes).toEqual([{ displayId: 7, from: M60, to: M120, kept: false, reason: 'timeout' }]);
    expect(ctl.isChanged(7)).toBe(false);
    expect(log.prompts.at(-1)).toBeNull();
    expect(log.changed.at(-1)).toBe(0);
  });
  it('keep cancels the timer and leaves the mode changed (hotkey stays armed)', async () => {
    const { ctl, log, advance } = rig();
    await ctl.apply(7, 'd', 'x', M60, M120);
    await ctl.answer(7, 'keep');
    await advance(30_000);
    expect(log.reverts).toEqual([]);
    expect(log.outcomes).toEqual([{ displayId: 7, from: M60, to: M120, kept: true, reason: 'keep' }]);
    expect(ctl.isChanged(7)).toBe(true);
    expect(ctl.isPending(7)).toBe(false);
    expect(log.changed.at(-1)).toBe(1);
  });
  it('answer revert (Esc, controller B) reverts at once', async () => {
    const { ctl, log } = rig();
    await ctl.apply(7, 'd', 'x', M60, M120);
    await ctl.answer(7, 'revert');
    expect(log.reverts).toEqual(['d']);
    expect(log.outcomes[0]).toMatchObject({ kept: false, reason: 'revert' });
  });
  it('answers for a display with no countdown are ignored', async () => {
    const { ctl, log } = rig();
    await ctl.answer(7, 'revert');
    await ctl.answer(7, 'keep');
    expect(log.reverts).toEqual([]);
    expect(log.outcomes).toEqual([]);
  });
  it('a second apply during the countdown is refused', async () => {
    const { ctl } = rig();
    await ctl.apply(7, 'd', 'x', M60, M120);
    expect((await ctl.apply(7, 'd', 'x', M120, M90)).ok).toBe(false);
  });
  it('apply after keep: Revert goes back to the very first mode', async () => {
    const { ctl, log } = rig();
    await ctl.apply(7, 'd', 'x', M60, M120);
    await ctl.answer(7, 'keep');
    await ctl.apply(7, 'd', 'x', M120, M90);
    expect(ctl.original(7)).toEqual(M60);
    await ctl.answer(7, 'keep');
    const r = await ctl.revert(7);
    expect(r.ok).toBe(true);
    expect(log.reverts).toEqual(['d']);
    expect(ctl.isChanged(7)).toBe(false);
  });
  it('revertAll (hotkey) reverts pending and kept displays', async () => {
    const { ctl, log } = rig();
    await ctl.apply(1, 'd1', 'a', M60, M120);
    await ctl.answer(1, 'keep');
    await ctl.apply(2, 'd2', 'b', M60, M90);
    await ctl.revertAll('hotkey');
    expect(log.reverts.sort()).toEqual(['d1', 'd2']);
    expect(ctl.changedIds()).toEqual([]);
    expect(log.outcomes.filter((o) => !o.kept)).toEqual([{ displayId: 2, from: M60, to: M90, kept: false, reason: 'hotkey' }]);
    expect(log.changed.at(-1)).toBe(0);
  });
  it('revertPending (quit, test window closed) leaves kept modes alone', async () => {
    const { ctl, log } = rig();
    await ctl.apply(1, 'd1', 'a', M60, M120);
    await ctl.answer(1, 'keep');
    await ctl.apply(2, 'd2', 'b', M60, M90);
    expect(ctl.hasPending()).toBe(true);
    await ctl.revertPending('quit');
    expect(log.reverts).toEqual(['d2']);
    expect(ctl.isChanged(1)).toBe(true);
    expect(ctl.hasPending()).toBe(false);
  });
  it('does not revert twice when the hotkey and the timer race', async () => {
    const { ctl, log, advance } = rig();
    await ctl.apply(7, 'd', 'x', M60, M120);
    const a = ctl.revertAll('hotkey');
    const b = ctl.revertAll('hotkey');
    await Promise.all([a, b]);
    await advance(20_000);
    expect(log.reverts).toEqual(['d']);
  });
  it('a revert that lands on another mode is reported, and the state is dropped', async () => {
    const { ctl } = rig({ revertNow: M90 });
    await ctl.apply(7, 'd', 'x', M60, M120);
    const r = await ctl.revert(7);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not the original/);
    expect(ctl.isChanged(7)).toBe(false);
  });
  it('a revert that throws is reported, and the state is dropped', async () => {
    const { ctl, log } = rig({ revertThrows: true });
    await ctl.apply(7, 'd', 'x', M60, M120);
    await ctl.answer(7, 'revert');
    expect(ctl.isChanged(7)).toBe(false);
    expect(log.outcomes[0].kept).toBe(false);
  });
  it('display unplugged during the countdown: no revert call, prompt cleared, outcome logged', async () => {
    const { ctl, log, advance } = rig();
    await ctl.apply(7, 'd', 'x', M60, M120);
    ctl.displayGone(7);
    await advance(20_000);
    expect(log.reverts).toEqual([]);
    expect(log.prompts.at(-1)).toBeNull();
    expect(log.outcomes).toEqual([{ displayId: 7, from: M60, to: M120, kept: false, reason: 'display-lost' }]);
    expect(ctl.isChanged(7)).toBe(false);
  });
  it('re-fits the test window after apply and after revert', async () => {
    const { ctl, log } = rig();
    await ctl.apply(7, 'd', 'x', M60, M120);
    expect(log.refits).toBe(1);
    await ctl.answer(7, 'revert');
    expect(log.refits).toBe(2);
  });
});
