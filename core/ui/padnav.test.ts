// SPDX-License-Identifier: GPL-3.0-only
// Controller focus over a fixture of the panel (boxes as laid out at 1280 x 800): every enabled control can be reached,
// there are no traps, values engage and leave, and the focus comes back after a dialog or a re-render.
import { describe, expect, it } from 'vitest';
import { focusables, nextIndex, PadNav, PAGE_LAYER, type Box, type Dir } from './padfocus';

interface Doc { activeElement: FakeControl | null }
class FakeControl {
  disabled = false; hidden = false; value = ''; checked = false; clicks = 0; events: string[] = [];
  selectedIndex = 0; options = { length: 3 }; min = '0'; max = '10'; step = '1';
  private classes = new Set<string>();
  classList = { add: (c: string) => { this.classes.add(c); }, remove: (c: string) => { this.classes.delete(c); }, contains: (c: string) => this.classes.has(c) };
  constructor(readonly doc: Doc, readonly id: string, readonly box: Box, readonly tagName = 'BUTTON', readonly type = '') {}
  getBoundingClientRect() { return { left: this.box.x, top: this.box.y, width: this.box.w, height: this.box.h }; }
  checkVisibility() { return !this.hidden; }
  hasAttribute(a: string) { return a === 'data-pad-default' && this.id === 'dlg-ok'; }
  focus() { this.doc.activeElement = this; }
  click() { this.clicks++; }
  scrollIntoView() { /* nothing to scroll */ }
  dispatchEvent(e: Event) { this.events.push(e.type); return true; }
}
const rootOf = (els: () => FakeControl[]) => ({ querySelectorAll: () => els() }) as unknown as HTMLElement;

function panel(doc: Doc): FakeControl[] {
  const c = (id: string, x: number, y: number, w: number, h: number, tag?: string, type?: string) => new FakeControl(doc, id, { x, y, w, h }, tag, type);
  // The top bar: Home, Target, Swap displays, (LAN state while on), Scorecard, and Menu at the right.
  const top = [c('home', 190, 8, 76, 32), c('target', 274, 8, 250, 32), c('swap', 532, 8, 130, 32), c('lanState', 670, 8, 130, 32), c('scorecard', 808, 8, 96, 32), c('menu', 1186, 8, 80, 32)];
  const list = [c('search', 12, 60, 236, 32, 'INPUT', 'text')];
  for (let i = 0; i < 16; i++) list.push(c(`row${i}`, 12, 110 + i * 36, 200, 32), c(`star${i}`, 216, 110 + i * 36, 32, 32));
  const page = [c('info', 690, 70, 32, 32), c('open', 1190, 70, 80, 32),
    c('more', 280, 380, 600, 32, 'SUMMARY'), c('adv', 420, 424, 200, 32, 'SELECT'),
    c('tabA', 280, 150, 100, 32), c('tabB', 384, 150, 100, 32), c('sel', 420, 210, 200, 32, 'SELECT'), c('range', 420, 252, 300, 24, 'INPUT', 'range'),
    c('num', 728, 250, 80, 30, 'INPUT', 'number'), c('check', 420, 292, 18, 18, 'INPUT', 'checkbox'), c('colour', 420, 330, 40, 28, 'INPUT', 'color'), c('reset', 280, 700, 120, 32)];
  return [...top, ...list, ...page];
}

function reachable(els: FakeControl[], from: number): Set<number> {
  const boxes = els.map((e) => e.box);
  const seen = new Set([from]);
  const todo = [from];
  while (todo.length) {
    const i = todo.pop()!;
    for (const d of ['up', 'down', 'left', 'right'] as Dir[]) {
      const j = nextIndex(boxes, i, d);
      if (j >= 0 && !seen.has(j)) { seen.add(j); todo.push(j); }
    }
  }
  return seen;
}

describe('focus reaches every enabled control in the panel fixture', () => {
  const els = panel({ activeElement: null });
  it('from any control', () => {
    for (let from = 0; from < els.length; from++) {
      const got = reachable(els, from);
      expect(els.filter((_, i) => !got.has(i)).map((e) => e.id), `from ${els[from].id}`).toEqual([]);
    }
  });
  it('disabled and hidden controls are skipped', () => {
    const all = panel({ activeElement: null });
    all[0].disabled = true; all[1].hidden = true;
    expect(focusables(rootOf(() => all)).map((e) => e.id)).not.toContain('home');
    expect(focusables(rootOf(() => all))).toHaveLength(all.length - 2);
  });
});

function rig() {
  const doc: Doc = { activeElement: null };
  const page = panel(doc);
  const dialog = [new FakeControl(doc, 'dlg-other', { x: 500, y: 400, w: 90, h: 32 }), new FakeControl(doc, 'dlg-ok', { x: 600, y: 400, w: 90, h: 32 })];
  const state = { dialog: false, page };
  const pageRoot = rootOf(() => state.page);
  const dlgRoot = rootOf(() => dialog);
  const nav = new PadNav(() => (state.dialog ? { key: 'dlg', root: dlgRoot } : { key: PAGE_LAYER, root: pageRoot }), doc);
  const get = (id: string) => [...state.page, ...dialog].find((e) => e.id === id)!;
  const on = (id: string) => { get(id).focus(); nav.sync(); };
  return { doc, state, nav, get, on, at: () => doc.activeElement?.id };
}

describe('PadNav', () => {
  it('A engages a slider or select, left / right change it, A leaves', () => {
    const r = rig();
    r.on('range');
    r.get('range').value = '5';
    expect(r.nav.activate()).toBe(true);
    expect(r.nav.engaged).toBe(r.get('range'));
    r.nav.move('right'); r.nav.move('right'); r.nav.move('left');
    r.nav.move('down'); // ignored while engaged
    expect(r.get('range').value).toBe('6');
    expect(r.at()).toBe('range');
    expect(r.get('range').events).toContain('change');
    r.nav.activate();
    expect(r.nav.engaged).toBeNull();
    r.on('sel');
    r.nav.activate(); r.nav.move('right');
    expect(r.get('sel').selectedIndex).toBe(1);
    expect(r.nav.leave()).toBe(true);
    expect(r.nav.leave()).toBe(false);
  });
  it('a colour is picked from a short list (the native picker cannot be driven)', () => {
    const r = rig();
    r.on('colour');
    r.get('colour').value = '#ffffff';
    r.nav.activate(); r.nav.move('left');
    expect(r.get('colour').value).toBe('#c0c0c0');
    expect(r.get('colour').clicks).toBe(0);
  });
  it('A presses a button or checkbox; with nothing focused it only focuses', () => {
    const r = rig();
    expect(r.nav.activate()).toBe(false);
    expect(r.doc.activeElement).not.toBeNull();
    expect(r.doc.activeElement!.clicks).toBe(0);
    r.on('check');
    r.nav.activate();
    expect(r.get('check').clicks).toBe(1);
  });
  it('a dialog takes the focus on its default control, keeps it inside, and gives it back afterwards', () => {
    const r = rig();
    r.on('menu');
    r.state.dialog = true;
    r.nav.sync();
    expect(r.at()).toBe('dlg-ok');
    for (const d of ['up', 'up', 'left', 'left', 'down', 'right'] as Dir[]) { r.nav.move(d); expect(r.at()).toMatch(/^dlg-/); }
    r.state.dialog = false;
    r.nav.sync();
    expect(r.at()).toBe('menu');
  });
  it('after a re-render the focus returns to the same place', () => {
    const r = rig();
    r.on('row3');
    const old = r.get('row3');
    r.state.page = panel(r.doc); // new elements, same layout
    r.doc.activeElement = null;
    old.hidden = true;
    r.nav.sync();
    r.nav.move('down');
    expect(r.at()).toBe('row4');
  });
});

describe('the Menu', () => {
  const items = (doc: Doc): FakeControl[] => ['media', 'shootout', 'lan', 'pad', 'updates', 'about']
    .map((id, i) => new FakeControl(doc, id, { x: 1006, y: 60 + i * 38, w: 244, h: 36 }));

  it('reaches every item, keeps the focus inside, and gives it back to the Menu button', () => {
    const doc: Doc = { activeElement: null };
    const page = panel(doc);
    const menu = items(doc);
    let open = false;
    const nav = new PadNav(() => (open ? { key: 'menu-pop', root: rootOf(() => menu) } : { key: PAGE_LAYER, root: rootOf(() => page) }), doc);
    page.find((e) => e.id === 'menu')!.focus();
    nav.sync();
    nav.activate();
    open = true;
    nav.sync();
    const seen = [doc.activeElement!.id];
    for (let i = 0; i < menu.length; i++) { nav.move('down'); seen.push(doc.activeElement!.id); }
    expect([...new Set(seen)]).toEqual(menu.map((e) => e.id));
    open = false;
    nav.sync();
    expect(doc.activeElement!.id).toBe('menu');
  });
});
