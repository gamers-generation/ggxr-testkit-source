// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { BLOCKS, filingDisplayId, measuringBlock, parseBlock, planAndroidSwap, planSwap, rescueBounds, type SwapDisplay, type SwapInput } from './swap-logic';

const D = (id: number, x: number): SwapDisplay => ({ id, bounds: { x, y: 0, width: 1920, height: 1080 }, workArea: { x, y: 0, width: 1920, height: 1040 } });
const two = [D(1, 0), D(2, 1920)];
const three = [D(1, 0), D(2, 1920), D(3, 3840)];
const base: SwapInput = { displays: two, primaryId: 1, panelId: 1, testId: 2, targetId: 2 };

describe('planSwap', () => {
  it('trades the panel and the running test', () => {
    expect(planSwap(base)).toEqual({ ok: true, panelFrom: 1, panelTo: 2, testFrom: 2, testTo: 1, running: true });
    expect(planSwap({ ...base, panelId: 2, testId: 1 })).toMatchObject({ panelTo: 1, testTo: 2 });
  });
  it('with no test, swaps the panel and the selected target', () => {
    expect(planSwap({ ...base, testId: null, targetId: 2 })).toMatchObject({ ok: true, panelTo: 2, testTo: 1, running: false });
  });
  it('uses where the test is, not a target selected since', () => {
    expect(planSwap({ ...base, displays: three, testId: 2, targetId: 3 })).toMatchObject({ panelTo: 2, testTo: 1 });
  });
  it('involves only two of three displays', () => {
    expect(planSwap({ ...base, displays: three, panelId: 3, testId: 2 })).toMatchObject({ panelFrom: 3, panelTo: 2, testFrom: 2, testTo: 3 });
  });
  it('moves the test away when both are on one display, keeping the panel', () => {
    expect(planSwap({ ...base, testId: 1, targetId: 1 })).toMatchObject({ panelTo: 1, testFrom: 1, testTo: 2 });
  });
  it('is disabled with one display, with a reason', () => {
    const p = planSwap({ ...base, displays: [D(1, 0)] });
    expect(p).toEqual({ ok: false, block: BLOCKS.oneDisplay });
  });
  it('is refused while the state says so, giving the first reason', () => {
    for (const b of [BLOCKS.mode, BLOCKS.power, measuringBlock('x'), BLOCKS.quick, BLOCKS.countdown, BLOCKS.dialog]) {
      expect(planSwap({ ...base, blocks: [b, BLOCKS.quick] })).toEqual({ ok: false, block: b });
    }
  });
  it('falls back to the primary display for displays that are gone', () => {
    expect(planSwap({ ...base, panelId: 9, testId: 2 })).toMatchObject({ panelFrom: 1, panelTo: 2, testTo: 1 });
    expect(planSwap({ ...base, testId: 9 })).toMatchObject({ panelTo: 1, testTo: 2 });
    expect(planSwap({ ...base, testId: null, targetId: null, panelId: null })).toMatchObject({ ok: true, panelTo: 1, testTo: 2 });
  });
});

describe('rescueBounds', () => {
  it('leaves a reachable panel alone', () => {
    expect(rescueBounds({ x: 100, y: 100, width: 800, height: 600 }, two, 1)).toBeNull();
  });
  it('centres a stranded panel on the primary display, within its work area', () => {
    const b = rescueBounds({ x: 2100, y: 100, width: 2400, height: 600 }, [D(1, 0)], 1)!;
    expect(b).toEqual({ x: 0, y: 220, width: 1920, height: 600 });
  });
});

describe('filing and messages', () => {
  it('files under the display being left while a swap is moving the window', () => {
    expect(filingDisplayId({ swappingFrom: 2, actualId: 1 })).toBe(2);
    expect(filingDisplayId({ swappingFrom: null, actualId: 1 })).toBe(1);
  });
  it('accepts only known blocks over IPC', () => {
    expect(parseBlock(BLOCKS.quick)).toEqual(BLOCKS.quick);
    expect(parseBlock({ code: 'nope', short: 'a', reason: 'b' })).toBeNull();
    expect(parseBlock(null)).toBeNull();
  });
});

describe('planAndroidSwap', () => {
  it('needs an external display', () => {
    expect(planAndroidSwap({ running: 'local', external: false, preferPhone: false })).toEqual({ ok: false, block: BLOCKS.noExternal });
  });
  it('moves a running test to the other screen', () => {
    expect(planAndroidSwap({ running: 'output', external: true, preferPhone: false })).toEqual({ ok: true, to: 'local', move: true });
    expect(planAndroidSwap({ running: 'local', external: true, preferPhone: true })).toEqual({ ok: true, to: 'output', move: true });
  });
  it('with no test, toggles where tests run', () => {
    expect(planAndroidSwap({ running: null, external: true, preferPhone: false })).toEqual({ ok: true, to: 'local', move: false });
    expect(planAndroidSwap({ running: null, external: true, preferPhone: true })).toEqual({ ok: true, to: 'output', move: false });
  });
  it('is refused while the warning is up, so swapping cannot skip it', () => {
    expect(planAndroidSwap({ running: 'output', external: true, preferPhone: false, blocks: [BLOCKS.gate] })).toEqual({ ok: false, block: BLOCKS.gate });
  });
});
