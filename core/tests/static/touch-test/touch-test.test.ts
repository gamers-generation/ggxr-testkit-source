// SPDX-License-Identifier: GPL-3.0-only
// Touchscreen test: interpolation, edges and corners, finger counts with cancel and loss, gestures off and back on,
// hidden without touch, and every way out.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestContext } from '../../../types';
import { GestureRecognizer, GestureSurface } from '../../../runner/gestures';
import { testEffects } from '../../../runner/gamepad';
import { discoverTests } from '../../../runner/loader';
import { classOfKind, entryFromEvent, entrySummary, measuredOf, parseEntry } from '../../../ui/scorecard';
import { buildGroups, mapToListed, navOrder, searchResults } from '../../../ui/order';
import { CATALOG, CATALOG_IDS } from '../../catalog';
import { hasTouch, markTouch, NO_TOUCH_MESSAGE, runsOnHandheld } from '../../touch';
import { cellsLeft, coveragePct, makeGrid, markSegment } from './grid';
import { Touches } from './touches';
import { DRAG_PX, HOLD_MS, resetCloseButton } from './shell';
import { createDeadSpots, UNREACHED, REACHED } from '../touch-dead-spots/index';
import { createMultiTouch } from '../touch-multi/index';
import { launcherBack } from '../../../../mobile/src/launcher-pad';

// ---- fake DOM ----------------------------------------------------------------------------------------------------------
class El {
  className = ''; textContent = ''; type = ''; width = 0; height = 0; removed = false;
  style: Record<string, string> = new Proxy<Record<string, string>>({ cssText: '' }, {
    set: (t: Record<string, string>, k: string, v: string) => {
      t[k] = v;
      if (k === 'cssText') for (const part of v.split(';')) { const [a, b] = part.split(':'); if (a && b) t[a.trim()] = b.trim(); }
      return true;
    },
  });
  fills: { style: string; x: number; y: number; w: number; h: number }[] = [];
  texts: string[] = [];
  private listeners = new Map<string, Set<(e: any) => void>>();
  getContext(): unknown {
    const g: any = { fillStyle: '', imageSmoothingEnabled: true, beginPath() {}, arc() {}, stroke() {} };
    g.fillRect = (x: number, y: number, w: number, h: number) => { this.fills.push({ style: g.fillStyle, x, y, w, h }); };
    g.fillText = (t: string) => { this.texts.push(t); };
    return g;
  }
  addEventListener(t: string, f: (e: any) => void): void { (this.listeners.get(t) ?? this.listeners.set(t, new Set()).get(t)!).add(f); }
  removeEventListener(t: string, f: (e: any) => void): void { this.listeners.get(t)?.delete(f); }
  fire(t: string, e: Record<string, unknown> = {}): void { for (const f of [...(this.listeners.get(t) ?? [])]) f({ preventDefault() {}, stopPropagation() {}, ...e }); }
  count(): number { return [...this.listeners.values()].reduce((n, s) => n + s.size, 0); }
  setPointerCapture(): void {}
  remove(): void { this.removed = true; }
}

let made: El[] = [];
let win: El & { innerWidth: number; innerHeight: number; devicePixelRatio: number };
const W = 960, H = 540;

beforeEach(() => {
  made = [];
  win = Object.assign(new El(), { innerWidth: W, innerHeight: H, devicePixelRatio: 2 });
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', { createElement: () => { const e = new El(); made.push(e); return e; } });
  resetCloseButton();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function context(extra: Partial<TestContext['display']> = {}, params: Record<string, unknown> = {}) {
  const logs: { event: string; data: any }[] = [];
  const close = vi.fn();
  const ctx: TestContext = {
    display: { width: W, height: H, dpr: 2, hz: 60, hdr: false, gamut: 'srgb', touch: true, ...extra },
    params, media: () => '', mediaItems: () => [], hud: () => undefined, close, log: (event, data) => { logs.push({ event, data }); },
  };
  return { ctx, logs, close };
}
const root = { appendChild() {} } as unknown as HTMLElement;
const el = (cls: string): El => [...made].reverse().find((e) => e.className === cls)!;
const touch = (x: number, y: number, id = 1, more: Record<string, unknown> = {}) => ({ pointerId: id, pointerType: 'touch', clientX: x, clientY: y, ...more });

// ---- grid --------------------------------------------------------------------------------------------------------------
describe('grid', () => {
  it('a fast swipe between two readings leaves no gaps', () => {
    const g = makeGrid(1000, 600, 50);
    markSegment(g, 5, 25, 995, 25);
    expect([...g.reached.slice(0, g.cols)].every((v) => v === 1)).toBe(true);
    expect(g.count).toBe(g.cols);
  });
  it('a diagonal crosses a connected path of cells, in any direction', () => {
    for (const [x0, y0, x1, y1] of [[3, 4, 990, 590], [990, 590, 3, 4], [990, 4, 3, 590], [500, 590, 505, 2], [0, 0, 600, 600]]) {
      const g = makeGrid(1000, 600, 50);
      const path = markSegment(g, x0, y0, x1, y1).map((i) => [i % g.cols, Math.floor(i / g.cols)]);
      for (let i = 1; i < path.length; i++) expect(Math.abs(path[i][0] - path[i - 1][0]) + Math.abs(path[i][1] - path[i - 1][1])).toBe(1);
      expect(path.at(-1)).toEqual([Math.min(g.cols - 1, Math.floor((x1 * g.cols) / 1000)), Math.min(g.rows - 1, Math.floor((y1 * g.rows) / 600))]);
    }
  });
  it('the corners and edges are reachable, including readings on and past the far edge', () => {
    for (const cell of [32, 48, 72]) {
      const g = makeGrid(853, 480, cell);
      for (const [x, y] of [[0, 0], [853, 0], [0, 480], [853.4, 480.9], [-1, -1]]) markSegment(g, x, y, x, y);
      for (const i of [0, g.cols - 1, (g.rows - 1) * g.cols, g.rows * g.cols - 1]) expect(g.reached[i]).toBe(1);
    }
  });
  it('100% only when nothing is left', () => {
    const g = makeGrid(1000, 600, 50);
    for (let r = 0; r < g.rows; r++) markSegment(g, 0, r * 50 + 25, r === g.rows - 1 ? 940 : 1000, r * 50 + 25);
    expect(cellsLeft(g)).toBe(1);
    expect(coveragePct(g)).toBe(99);
    markSegment(g, 999, 599, 999, 599);
    expect([cellsLeft(g), coveragePct(g)]).toEqual([0, 100]);
  });
});

// ---- dead spots ----------------------------------------------------------------------------------------------------------
describe('Dead spots view', () => {
  it('draws device-pixel cells that tile the screen to every edge', () => {
    const m = createDeadSpots(); const { ctx } = context(); m.mount(root, ctx);
    const c = el('touch-surface');
    expect([c.width, c.height]).toEqual([W * 2, H * 2]);
    const g = m.grid()!;
    expect(c.fills.filter((f) => f.style === UNREACHED)).toHaveLength(g.reached.length);
    expect(Math.max(...c.fills.map((f) => f.x + f.w))).toBe(W * 2);
    expect(Math.max(...c.fills.map((f) => f.y + f.h))).toBe(H * 2);
    expect(el('touch-status').textContent).toMatch(/0% covered, \d+ cells left\nAmber: Not reached yet/);
    expect(el('touch-status').textContent).not.toMatch(/dead cell|is dead/i);
    m.unmount();
  });
  it('fills along coalesced readings and the lift, and saves coverage as observed once', () => {
    const m = createDeadSpots(); const { ctx, logs } = context(); m.mount(root, ctx);
    const c = el('touch-surface');
    c.fire('pointerdown', touch(5, 5));
    c.fire('pointermove', touch(900, 5, 1, { getCoalescedEvents: () => [touch(900, 5), touch(900, 500)] }));
    c.fire('pointerup', touch(5, 500));
    const g = m.grid()!;
    expect(g.reached[0]).toBe(1);
    expect(g.reached[g.cols * g.rows - g.cols]).toBe(1); // bottom left, reached by the lift
    expect(c.fills.some((f) => f.style === REACHED)).toBe(true);
    m.closing!(); m.unmount();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ event: 'score:touch', data: { method: 'observed', cells: g.reached.length, coveragePct: coveragePct(g) } });
  });
  it('the mouse does not paint, A (tap) clears, and nothing reached saves nothing', () => {
    const m = createDeadSpots(); const { ctx, logs } = context(); m.mount(root, ctx);
    const c = el('touch-surface');
    c.fire('pointerdown', touch(5, 5, 1, { pointerType: 'mouse' }));
    expect(m.grid()!.count).toBe(0);
    c.fire('pointerdown', touch(5, 5));
    expect(m.gesture!('tap')).toBe(true);
    expect(m.grid()!.count).toBe(0);
    m.unmount();
    expect(logs).toEqual([]);
  });
  it('cell size changes the grid', () => {
    const m = createDeadSpots(); const { ctx } = context({}, { cell: 'large' }); m.mount(root, ctx);
    const large = m.grid()!.reached.length;
    m.update!({ cell: 'small' });
    expect(m.grid()!.reached.length).toBeGreaterThan(large);
    m.unmount();
  });
  it('unmount removes every listener and element', () => {
    const m = createDeadSpots(); const { ctx } = context(); m.mount(root, ctx);
    m.unmount();
    expect(win.count()).toBe(0);
    for (const e of made) expect(e.removed).toBe(true);
  });
});

// ---- multi-touch ---------------------------------------------------------------------------------------------------------
describe('Multi-touch view', () => {
  it('numbers fingers with the lowest free number', () => {
    const t = new Touches();
    expect([t.down(10, 0, 0), t.down(11, 0, 0), t.down(12, 0, 0)]).toEqual([1, 2, 3]);
    t.up(11);
    expect(t.down(13, 0, 0)).toBe(2);
    expect([t.count, t.max]).toEqual([3, 3]);
  });
  it('counts, keeps the highest, and leaves no marker after cancel, lost capture or a missed lift', () => {
    const m = createMultiTouch(); const { ctx, logs } = context(); m.mount(root, ctx);
    const c = el('touch-surface');
    for (let i = 1; i <= 5; i++) c.fire('pointerdown', touch(100 * i, 200, i));
    expect([m.touches.count, m.touches.max]).toEqual([5, 5]);
    c.fire('pointercancel', touch(100, 200, 1));
    c.fire('lostpointercapture', touch(200, 200, 2));
    c.fire('pointermove', touch(300, 200, 3, { buttons: 0 }));
    c.fire('pointerup', touch(400, 200, 4));
    expect(m.touches.list().map((f) => f.n)).toEqual([5]);
    c.fire('touchcancel', { touches: [] });
    expect(m.touches.count).toBe(0);
    expect(el('touch-status').textContent).toBe('Multi-touch: 0 touching now\nMost at once: 5');
    c.fire('pointerdown', touch(1, 1, 9));
    win.fire('blur');
    expect(m.touches.count).toBe(0);
    m.unmount();
    expect(logs).toEqual([{ event: 'score:touch', data: { maxTouches: 5, method: 'observed' } }]);
  });
  it('A starts the count again', () => {
    const m = createMultiTouch(); const { ctx } = context(); m.mount(root, ctx);
    const c = el('touch-surface');
    c.fire('pointerdown', touch(1, 1, 1)); c.fire('pointerdown', touch(2, 2, 2)); c.fire('pointerup', touch(2, 2, 2));
    m.gesture!('tap');
    expect(m.touches.max).toBe(1);
    m.unmount();
  });
});

// ---- gestures off inside ---------------------------------------------------------------------------------------------------
describe('runner gestures', () => {
  it('are off while a raw-touch test is mounted and back after it', () => {
    const seen: string[] = [];
    const r = new GestureRecognizer({ shortSide: () => 500 }, (g) => seen.push(g));
    let mounted: { rawTouch?: boolean } | null = createDeadSpots();
    const s = new GestureSurface(r, () => mounted?.rawTouch === true);
    const everything = (): void => {
      s.down(1, 0, 0, 0); s.up(1, 400, 0, 100);            // swipe
      s.down(1, 0, 0, 200); s.up(1, 0, 0, 260);            // tap
      s.down(1, 0, 0, 400); s.tick(1300); s.up(1, 0, 0, 1400); // long press
      s.down(1, 0, 0, 2000); s.down(2, 50, 0, 2000); s.tick(3000); s.up(1, 0, 0, 3100); s.up(2, 50, 0, 3100); // two fingers
    };
    everything();
    expect(seen).toEqual([]);
    mounted = null;
    everything();
    expect(seen).toEqual(['swipe-right', 'tap', 'long-press', 'two-finger-hold']);
    expect(createMultiTouch().rawTouch).toBe(true);
  });
});

// ---- hidden without touch --------------------------------------------------------------------------------------------------
describe('without a touchscreen', () => {
  const entries = discoverTests('public');
  const yes = { maxTouchPoints: 10 }, no = { maxTouchPoints: 0 };
  it('knows which displays can run it', () => {
    expect(hasTouch(yes)).toBe(true);
    expect(hasTouch(no)).toBe(false);
    expect(hasTouch({ ...yes, displayTouch: false })).toBe(false);
    expect(hasTouch({ ...yes, glasses: true })).toBe(false);
    expect(hasTouch({ ...no, displayTouch: true })).toBe(true);
    expect(markTouch([{ internal: true }, { internal: false }, { internal: false, touch: true }]).map((d) => (d as { touch?: boolean }).touch)).toEqual([undefined, false, true]);
    expect(markTouch([{ internal: false }])[0]).toEqual({ internal: false });
  });
  it('is the 17th entry with touch and left out of the list, favourites, search and stepping without', () => {
    expect(CATALOG.find((g) => g.key === 'panel-colour')!.ids).toContain('touch-test');
    expect(CATALOG_IDS).toHaveLength(17);
    expect(navOrder(entries, yes)).toHaveLength(17);
    expect(navOrder(entries, no)).toHaveLength(16);
    expect(buildGroups(entries, ['touch-test'], no).flatMap((g) => g.ids)).not.toContain('touch-test');
    expect(mapToListed(['touch-dead-spots'], entries, yes)).toEqual(['touch-test']);
    expect(mapToListed(['touch-test'], entries, no)).toEqual([]);
    expect(searchResults(entries, 'touch', yes).map((r) => r.id)).toContain('touch-test');
    expect(searchResults(entries, 'dead spots', no).map((r) => r.id)).not.toContain('touch-test');
  });
  it('a playlist or LAN run shows a plain message with a way out, not a blank screen', () => {
    for (const make of [createDeadSpots, createMultiTouch]) {
      made = [];
      const m = make(); const { ctx, close } = context({ touch: false }); m.mount(root, ctx);
      expect(el('touch-message').textContent).toContain(NO_TOUCH_MESSAGE);
      expect(made.some((e) => e.className === 'touch-surface')).toBe(false);
      vi.useFakeTimers();
      el('touch-close').fire('pointerdown', touch(1, 1));
      vi.advanceTimersByTime(HOLD_MS);
      expect(close).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
      m.unmount();
    }
  });
  it('every touch view is kept on the handheld', () => {
    for (const id of ['touch-test', 'touch-dead-spots', 'touch-multi']) expect(runsOnHandheld(id)).toBe(true);
    expect(runsOnHandheld('pixels')).toBe(false);
  });
});

// ---- exits -----------------------------------------------------------------------------------------------------------------
describe('exits', () => {
  it('Close needs a 1 s hold; a shorter press, a cancel or a drag does not close', () => {
    vi.useFakeTimers();
    const m = createDeadSpots(); const { ctx, close } = context(); m.mount(root, ctx);
    const b = el('touch-close');
    b.fire('pointerdown', touch(480, 60)); vi.advanceTimersByTime(HOLD_MS - 1); b.fire('pointerup', touch(480, 60));
    b.fire('pointerdown', touch(480, 60)); vi.advanceTimersByTime(500); b.fire('pointercancel', touch(480, 60)); vi.advanceTimersByTime(HOLD_MS);
    const before = b.style.left;
    b.fire('pointerdown', touch(480, 60)); b.fire('pointermove', touch(480 - DRAG_PX * 5, 300)); vi.advanceTimersByTime(HOLD_MS * 2); b.fire('pointerup', touch(420, 300));
    expect(close).not.toHaveBeenCalled();
    expect(b.style.left).not.toBe(before);
    b.fire('pointerdown', touch(420, 300)); vi.advanceTimersByTime(HOLD_MS);
    expect(close).toHaveBeenCalledTimes(1);
    expect(m.grid()!.count).toBe(0); // the button is not part of the grid
    m.unmount();
  });
  it('the button keeps its place across views and stays on screen', () => {
    const a = createDeadSpots(); a.mount(root, context().ctx);
    const b = el('touch-close');
    b.fire('pointerdown', touch(480, 60)); b.fire('pointermove', touch(5000, 5000)); b.fire('pointerup', touch(5000, 5000));
    a.unmount();
    const c = createMultiTouch(); c.mount(root, context().ctx);
    expect([el('touch-close').style.left, el('touch-close').style.top]).toEqual([`${W - 112}px`, `${H - 56}px`]);
    c.unmount();
  });
  it('controller Y closes; A, B and X do not', () => {
    expect(testEffects(['y'], false)).toEqual([{ kind: 'close' }]);
    expect(testEffects(['a', 'b', 'x'], false).some((e) => e.kind === 'close')).toBe(false);
  });
  it('Android Back stops a test on this screen', () => {
    expect(launcherBack({ powerRunning: false, keepOpen: false, gate: false, engaged: false, layoutQuestion: false, fov: false, testRunning: 'local', tab: 'tests' })).toBe('stop-local');
  });
  it('Esc and the on-screen Close go through the runner close, which saves first', () => {
    const host = readFileSync(new URL('../../../runner/host.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(host).toMatch(/e\.key === 'Escape'\) \{\n\s+e\.preventDefault\(\);\n\s+requestClose\(\);/);
    expect(host).toContain("case 'close': requestClose(); break;");
    expect(host).toContain('close: requestClose,');
    expect(host).toMatch(/current\?\.module\.closing\?\.\(\)[^\n]*\n\s+api\.closeTest\(\);/);
  });
});

// ---- scorecard -------------------------------------------------------------------------------------------------------------
describe('scorecard', () => {
  it('files both views as observed and reads them back', () => {
    const a = entryFromEvent({ event: 'score:touch', data: { coveragePct: 98, method: 'observed' } }, 'touch-dead-spots')!;
    const b = entryFromEvent({ event: 'score:touch', data: { maxTouches: 10, method: 'observed' } }, 'touch-multi')!;
    expect(classOfKind('touch')).toBe('observed');
    expect(parseEntry(JSON.parse(JSON.stringify(a)))).toMatchObject({ kind: 'touch', testId: 'touch-dead-spots' });
    expect(measuredOf({ deviceKey: 'k', deviceName: 'd', entries: [a, b] }).touch).toEqual({ coveragePct: 98, maxTouches: 10 });
    expect([entrySummary(a), entrySummary(b)]).toEqual(['Touch: 98% of the screen reached', 'Touch: most touches at once 10']);
  });
  it('claims no sampling rate or latency', () => {
    for (const id of ['touch-test', 'touch-dead-spots', 'touch-multi']) {
      const e = discoverTests('public').find((t) => t.manifest.id === id)!;
      expect(e.manifest.description).not.toMatch(/\d\s*(Hz|ms)\b/);
    }
  });
});
