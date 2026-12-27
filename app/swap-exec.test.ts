// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { ScoreIngestor, addEntry } from '../core/ui/scorecard';
import type { DeviceScorecard } from '../core/types';
import { Swapper, type SwapEnv, type SwapWindow } from './swap-exec';
import { BLOCKS, filingDisplayId, type SwapDisplay, type SwapInput } from './swap-logic';
import type { Rect } from './window-state';

const D = (id: number, x: number): SwapDisplay => ({ id, bounds: { x, y: 0, width: 1920, height: 1080 }, workArea: { x, y: 0, width: 1920, height: 1040 } });

class Win implements SwapWindow {
  calls: string[] = [];
  full = false;
  max = false;
  focused = false;
  constructor(private b: Rect) {}
  isDestroyed() { return false; }
  getBounds() { return this.b; }
  getNormalBounds() { return this.b; }
  setBounds(b: Rect) { this.calls.push(`bounds ${b.x}`); this.b = { ...b }; }
  isFullScreen() { return this.full; }
  setFullScreen(on: boolean) { this.calls.push(`full ${on}`); this.full = on; }
  isMaximized() { return this.max; }
  maximize() { this.calls.push('maximize'); this.max = true; }
  unmaximize() { this.calls.push('unmaximize'); this.max = false; }
  isMinimized() { return false; }
  restore() {}
  isFocused() { return this.focused; }
  focus() { this.calls.push('focus'); }
  moveTop() { this.calls.push('top'); }
}

function rig() {
  const state = { displays: [D(1, 0), D(2, 1920)], onWait: undefined as (() => void) | undefined };
  const panel = new Win({ x: 100, y: 100, width: 1200, height: 800 });
  const test = new Win({ x: 1920, y: 0, width: 1920, height: 1080 });
  test.full = true;
  const moved: [number, number][] = [];
  let before = 0;
  const env: SwapEnv = {
    displays: () => state.displays,
    primaryId: () => 1,
    panel: () => panel,
    test: () => test,
    wait: async () => { state.onWait?.(); },
    beforeMove: () => { before++; },
    moved: (t, p) => moved.push([t, p]),
  };
  const input = (): SwapInput => ({ displays: state.displays, primaryId: 1, panelId: 1, testId: 2, targetId: 2 });
  return { state, panel, test, moved, env, input, before: () => before, swapper: new Swapper(env) };
}

describe('Swapper', () => {
  it('trades the windows: leave fullscreen, move, enter fullscreen again', async () => {
    const r = rig();
    expect(await r.swapper.swap(r.input())).toMatchObject({ ok: true, testTo: 1 });
    expect(r.test.calls.slice(0, 4)).toEqual(['full false', 'bounds 0', 'bounds 0', 'full true']);
    expect(r.test.getBounds()).toEqual(r.state.displays[0].bounds);
    expect(r.test.full).toBe(true);
    expect(r.panel.getBounds().x).toBeGreaterThanOrEqual(1920);
    expect(r.moved).toEqual([[1, 2]]);
    expect(r.before()).toBe(1);
  });
  it('gives the panel its size back after a smaller display', async () => {
    const r = rig();
    r.state.displays = [D(1, 0), { ...D(2, 1920), workArea: { x: 1920, y: 0, width: 1920, height: 680 } }];
    await r.swapper.swap(r.input());
    expect(r.panel.getBounds().height).toBe(680);
    await r.swapper.swap({ displays: r.state.displays, primaryId: 1, panelId: 2, testId: 1, targetId: 1 });
    expect(r.panel.getBounds()).toMatchObject({ width: 1200, height: 800 });
  });
  it('keeps a maximized panel maximized', async () => {
    const r = rig();
    r.panel.max = true;
    await r.swapper.swap(r.input());
    expect(r.panel.max).toBe(true);
    expect(r.panel.calls.indexOf('unmaximize')).toBeLessThan(r.panel.calls.indexOf('maximize'));
  });
  it('moves nothing when refused', async () => {
    const r = rig();
    const plan = await r.swapper.swap({ ...r.input(), blocks: [BLOCKS.power] });
    expect(plan.ok).toBe(false);
    expect([...r.panel.calls, ...r.test.calls]).toEqual([]);
    expect(r.before()).toBe(0);
  });
  it('ignores a second swap while one is under way', async () => {
    const r = rig();
    const first = r.swapper.swap(r.input());
    expect(await r.swapper.swap(r.input())).toEqual({ ok: false, block: BLOCKS.busy });
    await first;
    expect(r.moved).toHaveLength(1);
  });
  it('panel destination unplugged mid-swap: the panel ends up on the primary display', async () => {
    const r = rig();
    let waits = 0;
    // Display 2 (where the panel is going) disappears after the test has left fullscreen.
    r.state.onWait = () => { if (++waits === 1) r.state.displays = [D(1, 0)]; };
    await r.swapper.swap(r.input());
    expect(r.panel.getBounds().x).toBeGreaterThanOrEqual(0);
    expect(r.panel.getBounds().x + r.panel.getBounds().width).toBeLessThanOrEqual(1920);
    expect(r.panel.calls.at(-1)).toBe('focus'); // on top of the test window it now shares the display with
    expect(r.moved).toEqual([[1, 1]]);
  });
  it('test destination unplugged mid-swap: the test falls back to the primary display', async () => {
    const r = rig();
    r.state.displays = [D(1, 0), D(2, 1920), D(3, 3840)];
    let waits = 0;
    r.state.onWait = () => { if (++waits === 2) r.state.displays = [D(1, 0), D(2, 1920)]; };
    await r.swapper.swap({ displays: r.state.displays, primaryId: 1, panelId: 3, testId: 2, targetId: 2 });
    expect(r.test.getBounds()).toEqual(D(1, 0).bounds);
    expect(r.test.full).toBe(true);
    expect(r.moved[0][0]).toBe(1);
  });
  it('rescues a panel left off-screen by a removed display', () => {
    const r = rig();
    r.panel.setBounds({ x: 2400, y: 100, width: 1200, height: 800 });
    r.state.displays = [D(1, 0)];
    expect(r.swapper.rescuePanel()).toBe(true);
    expect(r.panel.getBounds().x).toBe(360);
    expect(r.swapper.rescuePanel()).toBe(false);
  });
});

describe('scorecard filing across a swap', () => {
  it('keeps results recorded before with the old display and files later ones under the new one', async () => {
    const r = rig();
    let cards: DeviceScorecard[] = [];
    let swappingFrom: number | null = null;
    const under = () => (r.test.getBounds().x >= 1920 ? 2 : 1);
    const timers: (() => void)[] = [];
    const ing = new ScoreIngestor({
      file: (e) => {
        const id = filingDisplayId({ swappingFrom, actualId: under() });
        cards = addEntry(cards, { label: `Display ${id}`, pixels: { width: 1920, height: 1080 } }, e);
      },
      setTimeout: (fn) => timers.push(fn),
      clearTimeout: () => {},
    });
    r.env.beforeMove = (p) => { ing.flush(); swappingFrom = p.testFrom; };
    r.env.moved = () => { swappingFrom = null; };
    ing.push({ event: 'spl', data: { device: 'x', db: 70 } }); // held back 400 ms: still waiting when swapping
    r.state.onWait = () => ing.push({ event: 'score:fov', data: { hDeg: 40 } }); // arrives while the window is moving
    await r.swapper.swap(r.input());
    r.state.onWait = undefined;
    ing.push({ event: 'score:fov', data: { hDeg: 50 } });
    const of = (label: string) => cards.find((c) => c.deviceName === label)?.entries.map((e) => e.kind) ?? [];
    expect(of('Display 2').filter((k) => k === 'spl')).toHaveLength(1);
    expect(of('Display 2').filter((k) => k === 'fov').length).toBeGreaterThan(0);
    expect(of('Display 1')).toEqual(['fov']);
  });
});
