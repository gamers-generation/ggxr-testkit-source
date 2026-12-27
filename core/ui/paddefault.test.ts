// SPDX-License-Identifier: GPL-3.0-only
// The controller's default focus on the panel's screens.
import { describe, expect, it } from 'vitest';
import { PadNav, PAGE_LAYER } from './padfocus';
import { panelPage, type PanelState } from './paddefault';
import { hintsFor, defaultSettings } from '../runner/padconfig';

interface Doc { activeElement: Fake | null }
class Fake {
  disabled = false; hidden = false; isConnected = true; clicks = 0; kids: Fake[] = [];
  classList = { add: () => undefined, remove: () => undefined };
  constructor(readonly doc: Doc, readonly id: string, readonly tagName = 'BUTTON', readonly type = '') {}
  querySelectorAll(): Fake[] { return this.kids.flatMap((k) => (k.kids.length ? k.querySelectorAll() : [k])); }
  getBoundingClientRect() { return { left: 0, top: 0, width: 10, height: 10 }; }
  checkVisibility() { return !this.hidden; }
  hasAttribute() { return false; }
  focus() { this.doc.activeElement = this; }
  click() { this.clicks++; }
  scrollIntoView() { /* nothing to scroll */ }
}

function rig() {
  const doc: Doc = { activeElement: null };
  const all = new Map<string, Fake>();
  const el = (id: string, kids: Fake[] = [], tag?: string, type?: string): Fake => {
    const e = new Fake(doc, id, tag, type);
    e.kids = kids;
    all.set(id, e);
    return e;
  };
  const search = el('search', [], 'INPUT', 'search');
  const home = el('home');
  const start = el('start', [el('start-quick'), el('start-last'), el('start-fav')]);
  const test = el('test', [el('info'), el('btn-open')]);
  const shootout = el('screen-shootout', [el('playlist')]);
  const scorecard = el('screen-scorecard', [el('device'), el('export')]);
  const quick = el('screen-quick', [el('yes'), el('no')]);
  const body = el('body', [search, home, start, test, shootout, scorecard, quick]);
  const state: PanelState = { screen: 'start', quickRunning: false };
  /** Show one screen, hiding the controls of the others. */
  const show = (screen: PanelState['screen']): void => {
    state.screen = screen;
    const root = { start, test, shootout, scorecard, quick }[screen];
    for (const s of [start, test, shootout, scorecard, quick]) for (const k of s.kids) k.hidden = s !== root;
  };
  show('start');
  const get = (id: string) => all.get(id)!;
  const asHtml = (id: string) => get(id) as unknown as HTMLElement;
  const nav = new PadNav(() => ({ key: PAGE_LAYER, root: body as unknown as HTMLElement }), doc, () => panelPage(state, asHtml));
  /** A controller connects and a frame runs. */
  const connect = (): void => { nav.arm(); nav.sync(); };
  return { doc, nav, state, show, connect, get, at: () => doc.activeElement?.id };
}

describe('panel default focus', () => {
  it('on Home: the first A starts the Quick check', () => {
    const r = rig();
    r.connect();
    expect(r.at()).toBe('start-quick');
    expect(r.nav.activate()).toBe(true);
    expect(r.get('start-quick').clicks).toBe(1);
  });
  it('on Home the hint says A Open', () => {
    const hints = hintsFor('panel', 'xbox', defaultSettings().bindings, { kind: 'open' });
    expect(hints[0]).toMatchObject({ key: 'A', label: 'Open' });
    expect(hints.map((h) => h.label)).not.toContain('Favourite');
  });
  it('on a test page: the first A presses Open / Close test', () => {
    const r = rig();
    r.show('test');
    r.connect();
    expect(r.nav.activate()).toBe(true);
    expect(r.get('btn-open').clicks).toBe(1);
  });
  it('follows a screen change when nothing is focused', () => {
    const r = rig();
    r.connect();
    for (const [screen, id] of [['test', 'btn-open'], ['scorecard', 'device'], ['shootout', 'playlist'], ['quick', 'yes'], ['start', 'start-quick']] as const) {
      r.show(screen);
      r.nav.sync();
      expect(r.at(), screen).toBe(id);
    }
  });
  it('keeps the focus in a text field', () => {
    const r = rig();
    r.get('search').focus();
    r.connect();
    r.show('test');
    r.nav.sync();
    expect(r.at()).toBe('search');
  });
  it('does not move an existing focus', () => {
    const r = rig();
    r.get('home').focus();
    r.connect();
    r.show('test');
    r.nav.sync();
    expect(r.at()).toBe('home');
  });
  it('leaves a Quick check question alone, so that A still means Yes', () => {
    const r = rig();
    r.connect();
    r.show('quick');
    r.state.quickRunning = true;
    r.nav.sync();
    r.connect();
    expect(r.nav.focused()).toBeNull();
    r.state.quickRunning = false; // the check ended
    r.nav.sync();
    expect(r.at()).toBe('yes');
  });
  it('waits for a main control that is not drawn yet, and skips a disabled one', () => {
    const r = rig();
    r.show('scorecard');
    for (const k of r.get('screen-scorecard').kids) k.hidden = true;
    r.connect();
    expect(r.nav.focused()).toBeNull();
    for (const k of r.get('screen-scorecard').kids) k.hidden = false;
    r.nav.sync();
    expect(r.at()).toBe('device');
    const none = rig();
    none.get('start-quick').disabled = true;
    none.connect();
    expect(none.at()).toBe('start-last');
  });
  it('keeps the focus when a re-render replaces the focused element', () => {
    const r = rig();
    r.connect();
    const old = r.get('start-quick');
    const at = () => ({ left: 0, top: 300, width: 10, height: 10 });
    old.getBoundingClientRect = at;
    r.nav.sync(); // remembers where it was
    old.isConnected = false;
    const start = r.get('start');
    const next = new Fake(r.doc, 'start-quick-new');
    next.getBoundingClientRect = at;
    start.kids = [next, ...start.kids.slice(1)];
    r.doc.activeElement = null;
    r.nav.sync();
    expect(r.at()).toBe('start-quick-new');
  });
});
