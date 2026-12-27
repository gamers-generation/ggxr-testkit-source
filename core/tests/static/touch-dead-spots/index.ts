// SPDX-License-Identifier: GPL-3.0-only
// Touchscreen, Dead spots view: cells fill as a finger passes.
import type { TestContext, TestModule } from '../../../types';
import { cellsLeft, coveragePct, makeGrid, markSegment, type Grid } from '../touch-test/grid';
import { feedTouches, Touches } from '../touch-test/touches';
import { mountShell, onAndroid, SWAP_REASON, type Shell } from '../touch-test/shell';

export const CELL_PX: Readonly<Record<string, number>> = { small: 32, medium: 48, large: 72 };
export const UNREACHED = '#d9a441';
export const REACHED = '#16171a';
export const LINE = '#3c4048';
export const UNREACHED_LINE = '#111214';

const cellOf = (v: unknown): number => CELL_PX[String(v)] ?? CELL_PX.medium;

export function createDeadSpots(): TestModule & { grid(): Grid | null } {
  let root: HTMLElement | null = null;
  let ctx: TestContext | null = null;
  let shell: Shell | null = null;
  let grid: Grid | null = null;
  let cell = CELL_PX.medium;
  let dirty = false;
  let teardown: () => void = () => undefined;
  const touches = new Touches();

  const drawCell = (i: number): void => {
    if (!shell || !grid) return;
    const col = i % grid.cols, row = Math.floor(i / grid.cols);
    const W = shell.canvas.width, H = shell.canvas.height;
    const x = Math.floor((col * W) / grid.cols), y = Math.floor((row * H) / grid.rows);
    const cw = Math.floor(((col + 1) * W) / grid.cols) - x, ch = Math.floor(((row + 1) * H) / grid.rows) - y;
    const hit = !!grid.reached[i];
    shell.g.fillStyle = hit ? LINE : UNREACHED_LINE;
    shell.g.fillRect(x, y, cw, ch);
    shell.g.fillStyle = hit ? REACHED : UNREACHED;
    shell.g.fillRect(x + 1, y + 1, cw - 2, ch - 2);
  };

  const status = (): void => {
    if (!shell || !grid) return;
    const left = cellsLeft(grid);
    shell.setStatus(left === 0
      ? `Dead spots: 100% covered\nEvery cell was reached.`
      : `Dead spots: ${coveragePct(grid)}% covered, ${left} cell${left === 1 ? '' : 's'} left\nAmber: Not reached yet. Drag Close to reach under it.`);
    shell.dim(touches.count > 0);
  };

  const save = (): void => {
    if (!dirty || !grid || !ctx) return;
    dirty = false;
    ctx.log('score:touch', { coveragePct: coveragePct(grid), cellsReached: grid.count, cells: grid.reached.length, method: 'observed' });
  };

  const clear = (): void => {
    if (!shell) return;
    dirty = false;
    grid = makeGrid(shell.w, shell.h, cell);
    for (let i = 0; i < grid.reached.length; i++) drawCell(i);
    status();
  };

  const stroke = (x0: number, y0: number, x1: number, y1: number): void => {
    if (!grid) return;
    const fresh = markSegment(grid, x0, y0, x1, y1);
    if (fresh.length) dirty = true;
    for (const i of fresh) drawCell(i);
  };

  function build(): void {
    if (!root || !ctx) return;
    touches.clear();
    const m = mountShell(root, ctx);
    shell = m.shell;
    let detach = (): void => undefined;
    grid = null;
    if (shell) {
      detach = feedTouches(shell.canvas, window, touches, { stroke, change: status });
      clear();
      // QA captures only (not a setting): a few strokes, never saved to a scorecard.
      if (ctx.params.demoStrokes === true) {
        const { w, h } = shell;
        for (let i = 0; i < 6; i++) stroke(i % 2 ? w : 0, (h * i) / 6, i % 2 ? 0 : w, (h * (i + 1)) / 6);
        stroke(0, 0, 0, h); stroke(0, h - 1, w * 0.6, h - 1);
        dirty = false;
        status();
      }
    }
    const onHide = (): void => save();
    window.addEventListener('pagehide', onHide);
    teardown = () => { window.removeEventListener('pagehide', onHide); detach(); m.remove(); };
  }

  const rebuild = (): void => { save(); teardown(); build(); };
  let resize: (() => void) | null = null;

  return {
    rawTouch: true,
    grid: () => grid,
    mount(el, c) {
      root = el; ctx = c;
      cell = cellOf(c.params.cell);
      build();
      // A rotated or resized screen needs a new grid.
      resize = () => { if (shell && (shell.w !== window.innerWidth || shell.h !== window.innerHeight)) rebuild(); };
      window.addEventListener('resize', resize);
    },
    update(p) {
      const next = cellOf(p.cell);
      if (next !== cell) { cell = next; save(); clear(); }
    },
    gesture(g) { if (g === 'tap') clear(); return true; },
    key(e) {
      if (e.key !== 'c' && e.key !== 'C' && e.key !== ' ') return false;
      clear();
      return true;
    },
    busy: () => (shell && onAndroid() ? SWAP_REASON : null),
    displayChanged: rebuild,
    closing: save,
    unmount() {
      save();
      teardown();
      teardown = () => undefined;
      if (resize) window.removeEventListener('resize', resize);
      resize = null; shell = null; grid = null; root = null; ctx = null;
      touches.clear();
    },
  };
}

export default createDeadSpots();
