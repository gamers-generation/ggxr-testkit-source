// SPDX-License-Identifier: GPL-3.0-only
// Carries out a display swap on the two windows. Electron-free (the windows come through an interface) so the order of
// steps and the unplug fallback can be tested. The windows are only moved: nothing is reloaded or sent to the test.
import { BLOCKS, panelBoundsOn, planSwap, rescueBounds, type SwapDisplay, type SwapInput, type SwapPlan } from './swap-logic';
import type { Rect } from './window-state';

/** The parts of BrowserWindow the swap uses. */
export interface SwapWindow {
  isDestroyed(): boolean;
  getBounds(): Rect;
  getNormalBounds(): Rect;
  setBounds(b: Rect): void;
  isFullScreen(): boolean;
  setFullScreen(on: boolean): void;
  isMaximized(): boolean;
  maximize(): void;
  unmaximize(): void;
  isMinimized(): boolean;
  restore(): void;
  isFocused(): boolean;
  focus(): void;
  moveTop(): void;
}

export interface SwapEnv {
  /** Fresh list on every call: a display can be unplugged between two steps. */
  displays(): SwapDisplay[];
  primaryId(): number;
  panel(): SwapWindow | null;
  test(): SwapWindow | null;
  wait(ms: number): Promise<void>;
  /** Results still waiting to be filed are filed now, under the display they were measured on. */
  beforeMove(plan: SwapPlan & { ok: true }): void;
  /** The windows are in place. `testTo` is where the test is now (the new target display). */
  moved(testTo: number, panelId: number): void;
}

/** Time for Windows to finish a fullscreen change before the next step. */
export const SETTLE_MS = 120;

const near = (a: Rect, b: Rect): boolean => Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2 && Math.abs(a.width - b.width) <= 2 && Math.abs(a.height - b.height) <= 2;
const alive = (w: SwapWindow | null): w is SwapWindow => !!w && !w.isDestroyed();

export class Swapper {
  private running = false;
  /** A panel that had to shrink for a smaller display gets its size back when it moves on. */
  private shrunk: { from: Rect; to: Rect } | null = null;
  constructor(private readonly env: SwapEnv) {}

  get busy(): boolean { return this.running; }

  /** What a swap would do now (the button's enabled state). */
  plan(input: SwapInput): SwapPlan {
    return this.running ? { ok: false, block: BLOCKS.busy } : planSwap(input);
  }

  async swap(input: SwapInput): Promise<SwapPlan> {
    const plan = this.plan(input);
    if (!plan.ok) return plan;
    this.running = true;
    try {
      const env = this.env;
      const test = plan.running ? env.test() : null;
      const panel = env.panel();
      const hadFocus = alive(test) && test.isFocused() ? test : panel;
      env.beforeMove(plan);
      if (alive(test)) await this.moveFullscreen(test, plan.testTo);
      if (plan.panelTo !== plan.panelFrom) await this.movePanel(plan.panelTo);
      const testTo = await this.settle(test, plan.testTo);
      // Two windows on one display (only after an unplug): the panel goes on top so it can be reached.
      const p = env.panel();
      const panelId = alive(p) ? this.displayUnder(p.getBounds()) : plan.panelTo;
      if (alive(p) && alive(test) && panelId === testTo) { p.moveTop(); p.focus(); }
      else if (alive(hadFocus)) hadFocus.focus();
      env.moved(testTo, panelId);
      return { ...plan, testTo };
    } finally {
      this.running = false;
    }
  }

  private find(id: number): SwapDisplay {
    const all = this.env.displays();
    return all.find((d) => d.id === id) ?? all.find((d) => d.id === this.env.primaryId()) ?? all[0];
  }

  /** Display with the largest share of a window (the primary one when it is on none). */
  private displayUnder(b: Rect): number {
    let best = this.env.primaryId();
    let area = 0;
    for (const d of this.env.displays()) {
      const w = Math.min(b.x + b.width, d.bounds.x + d.bounds.width) - Math.max(b.x, d.bounds.x);
      const h = Math.min(b.y + b.height, d.bounds.y + d.bounds.height) - Math.max(b.y, d.bounds.y);
      if (w > 0 && h > 0 && w * h > area) { area = w * h; best = d.id; }
    }
    return best;
  }

  /** Leave fullscreen, move, enter fullscreen again, and check the result against the display's bounds. */
  private async moveFullscreen(win: SwapWindow, id: number): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (win.isDestroyed()) return;
      if (win.isFullScreen()) { win.setFullScreen(false); await this.env.wait(SETTLE_MS); }
      if (win.isDestroyed()) return;
      const d = this.find(id);
      win.setBounds(d.bounds);
      // Across displays with different scaling Windows can size the first move with the old scale: set it twice.
      win.setBounds(d.bounds);
      win.setFullScreen(true);
      await this.env.wait(SETTLE_MS);
      if (win.isDestroyed() || near(win.getBounds(), this.find(id).bounds)) return;
    }
  }

  private async movePanel(id: number): Promise<void> {
    const win = this.env.panel();
    if (!alive(win)) return;
    if (win.isMinimized()) win.restore();
    const full = win.isFullScreen();
    const max = !full && win.isMaximized();
    if (full) win.setFullScreen(false);
    if (max) win.unmaximize();
    if (full || max) await this.env.wait(SETTLE_MS);
    if (win.isDestroyed()) return;
    const now = win.getNormalBounds();
    // Unchanged since the last shrink (a few px of rounding between scalings): the earlier size is the wanted one.
    const s = this.shrunk;
    const wanted = s && Math.abs(now.width - s.to.width) <= 4 && Math.abs(now.height - s.to.height) <= 4 ? { ...now, width: s.from.width, height: s.from.height } : now;
    const target = panelBoundsOn(this.find(id), wanted);
    this.shrunk = target.width < wanted.width || target.height < wanted.height ? { from: wanted, to: target } : null;
    win.setBounds(target);
    win.setBounds(target);
    if (max) win.maximize();
    if (full) win.setFullScreen(true);
    win.moveTop();
  }

  /** A display unplugged during the swap: fall back to the primary display, for the test and for a stranded panel. */
  private async settle(test: SwapWindow | null, testTo: number): Promise<number> {
    const all = this.env.displays();
    let to = testTo;
    if (!all.some((d) => d.id === to)) {
      to = this.find(to).id;
      if (alive(test)) await this.moveFullscreen(test, to);
    }
    this.rescuePanel();
    return to;
  }

  /** Also used when a display is removed at any other time. */
  rescuePanel(): boolean {
    const win = this.env.panel();
    if (!alive(win) || win.isMinimized() || win.isFullScreen() || win.isMaximized()) return false;
    const b = rescueBounds(win.getBounds(), this.env.displays(), this.env.primaryId());
    if (!b) return false;
    win.setBounds(b);
    win.setBounds(b);
    win.moveTop();
    return true;
  }
}
