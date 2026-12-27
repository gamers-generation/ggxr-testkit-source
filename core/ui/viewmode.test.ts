// SPDX-License-Identifier: GPL-3.0-only
// View: Simple | Advanced: the table, both defaults, what stays visible, search, focus and the panel's markup.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverTests } from '../runner/loader';
import { defaultSettings, hintsFor } from '../runner/padconfig';
import { defaultParams, moreState, resetParams } from '../runner/params';
import type { ParamSpec } from '../types';
import { CATALOG } from '../tests/catalog';
import { buildGroups, searchResults } from './order';
import { PadNav, PAGE_LAYER } from './padfocus';
import { panelPage } from './paddefault';
import { renderParams } from './params';
import {
  ADVANCED, VIEW_KEY, applyView, firstView, isAdvancedTest, moreRowShown, pageHidden, readView, saveView, shows,
  stepOrder, visibleGroups, type Feature, type ViewStore,
} from './viewmode';

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const features = Object.keys(ADVANCED) as Feature[];
const entries = discoverTests();
const touch = { maxTouchPoints: 0 };
const FILMING = ['patch-sequencer', 'latency-flash', 'sync-slate'];

function store(seed: Record<string, string> = {}): ViewStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed));
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); } };
}

describe('the table', () => {
  it('Simple hides exactly what is listed, Advanced hides nothing', () => {
    expect([...features].sort()).toEqual(['connect-pc', 'favourites', 'filming-tools', 'lan-sync', 'measure', 'more-options', 'shootout']);
    for (const f of features) {
      expect(shows('simple', f), f).toBe(false);
      expect(shows('advanced', f), f).toBe(true);
    }
  });
  it('the filming tools are the advanced tests', () => {
    const all = CATALOG.flatMap((g) => g.ids);
    expect(all.filter(isAdvancedTest)).toEqual(FILMING);
  });
  it('every data-adv in the panel and the launcher names a row of it', () => {
    for (const html of [read('../panel.html'), read('../../mobile/src/index.html')]) {
      const used = [...html.matchAll(/data-adv="([^"]+)"/g)].map((m) => m[1]);
      expect(used.length).toBeGreaterThan(0);
      for (const f of used) expect(features).toContain(f);
    }
    const panel = read('../panel.html');
    for (const [id, f] of [['shootout-btn', 'shootout'], ['lan-btn', 'lan-sync'], ['start-fav', 'favourites']]) {
      expect(panel).toMatch(new RegExp(`id="${id}"[^>]*data-adv="${f}"`));
    }
  });
  it('nothing Simple keeps is marked', () => {
    const panel = read('../panel.html');
    for (const id of ['start-quick', 'start-last', 'display-btn', 'swap-btn', 'scorecard-btn', 'media-btn', 'pad-chip', 'updates-btn', 'about-btn', 'info-btn']) {
      expect(panel).not.toMatch(new RegExp(`id="${id}"[^>]*data-adv`));
    }
  });
});

describe('default and saving', () => {
  it('a fresh install starts Simple', () => {
    expect(firstView({})).toBe('simple');
    expect(firstView({ favourites: 0, playlists: 0, scorecards: 0 })).toBe('simple');
  });
  it('favourites, saved playlists or saved scorecards start Advanced', () => {
    for (const k of ['favourites', 'playlists', 'scorecards'] as const) expect(firstView({ [k]: 1 }), k).toBe('advanced');
  });
  it('is decided once and then read back', () => {
    const kv = store();
    expect(readView(kv)).toBeNull();
    saveView(kv, 'advanced');
    expect(readView(kv)).toBe('advanced');
    expect(readView(store({ [VIEW_KEY]: 'junk' }))).toBeNull();
    const broken: ViewStore = { getItem: () => { throw new Error('no storage'); }, setItem: () => { throw new Error('no storage'); } };
    expect(readView(broken)).toBeNull();
    expect(() => saveView(broken, 'simple')).not.toThrow();
  });
});

describe('lists', () => {
  const favourites = ['latency-flash', 'pixels'];
  const groups = (mode: 'simple' | 'advanced') => visibleGroups(buildGroups(entries, favourites, touch), mode);
  it('Simple drops Favourites and Filming tools; switching back restores the same list', () => {
    const before = groups('advanced');
    expect(before.map((g) => g.key)).toEqual(['favourites', 'panel-colour', 'clarity-xr', 'motion', 'media', 'filming']);
    expect(groups('simple').map((g) => g.key)).toEqual(['panel-colour', 'clarity-xr', 'motion', 'media']);
    expect(groups('advanced')).toEqual(before);
    expect(favourites).toEqual(['latency-flash', 'pixels']);
  });
  it('only the view key is written by a round trip', () => {
    const kv = store({ 'ggxr.favourites': '["pixels"]', 'ggxr.recent': '["sbs-3d"]' });
    saveView(kv, 'simple');
    saveView(kv, 'advanced');
    expect(Object.fromEntries(kv.data)).toEqual({ 'ggxr.favourites': '["pixels"]', 'ggxr.recent': '["sbs-3d"]', [VIEW_KEY]: 'advanced' });
  });
  it('search still finds the hidden tools, old names too', () => {
    for (const q of ['latency', 'sync slate', 'patch']) {
      expect(searchResults(entries, q, touch).some((r) => isAdvancedTest(r.id)), q).toBe(true);
    }
  });
  it('previous / next skips hidden tools but keeps the one that is open', () => {
    const ids = ['audio-check', ...FILMING];
    expect(stepOrder(ids, 'simple')).toEqual(['audio-check']);
    expect(stepOrder(ids, 'simple', 'latency-flash')).toEqual(['audio-check', 'latency-flash']);
    expect(stepOrder(ids, 'advanced')).toEqual(ids);
  });
});

describe('what is running or set stays visible', () => {
  it('LAN while it is on, Shootout while a playlist runs', () => {
    expect(shows('simple', 'lan-sync', true)).toBe(true);
    expect(shows('simple', 'shootout', true)).toBe(true);
    const els = ['shootout', 'lan-sync', 'favourites'].map((f) => ({ dataset: { adv: f }, hidden: false }));
    const root = { querySelectorAll: (s: string) => (s === '[data-adv]' ? els : []) } as unknown as ParentNode;
    applyView(root, 'simple', { 'lan-sync': true });
    expect(els.map((e) => e.hidden)).toEqual([true, false, true]);
    applyView(root, 'simple', { shootout: true });
    expect(els.map((e) => e.hidden)).toEqual([false, true, true]);
    applyView(root, 'advanced');
    expect(els.map((e) => e.hidden)).toEqual([false, false, false]);
  });
  it('a changed "More options" value keeps its row', () => {
    const specs: ParamSpec[] = [{ key: 'z', label: 'Zoom', type: 'number', default: 4, advanced: true }];
    const at = (z: number) => moreState(specs, { z }, defaultParams(specs));
    expect(moreRowShown('simple', at(4))).toBe(false);
    expect(moreRowShown('advanced', at(4))).toBe(true);
    expect(moreRowShown('simple', at(8))).toBe(true);
    expect(moreRowShown('advanced', { count: 0, changed: false })).toBe(false);
    const values = { z: 8 };
    resetParams(specs, values);
    expect(moreRowShown('simple', moreState(specs, values))).toBe(false);
  });
});

describe('the "More options" form', () => {
  class El {
    kids: El[] = []; hidden = false; open = false; className = ''; textContent = ''; id = ''; value = ''; type = ''; checked = false; title = ''; htmlFor = '';
    on = new Map<string, () => void>();
    classList = { toggle: () => undefined };
    constructor(readonly tag: string) {}
    append(...k: El[]) { this.kids.push(...k); }
    replaceChildren(...k: El[]) { this.kids = k; }
    addEventListener(t: string, f: () => void) { this.on.set(t, f); }
    removeAttribute() {}
    querySelector() { return null; }
    all(): El[] { return [this, ...this.kids.flatMap((k) => k.all())]; }
  }
  afterEach(() => vi.unstubAllGlobals());
  const specs: ParamSpec[] = [{ key: 'on', label: 'On', type: 'boolean', default: false, advanced: true }];
  const draw = (values: Record<string, unknown>, view: 'simple' | 'advanced') => {
    vi.stubGlobal('document', { createElement: (t: string) => new El(t) });
    const root = new El('div');
    renderParams(root as unknown as HTMLElement, specs, values, () => undefined, { view });
    const find = (p: (e: El) => boolean) => root.all().find(p)!;
    return { root, more: find((e) => e.className === 'more-options'), box: find((e) => e.id === 'param-on') };
  };
  it('is absent in Simple while everything is at its default', () => {
    expect(draw({ on: false }, 'simple').more.hidden).toBe(true);
    expect(draw({ on: false }, 'advanced').more.hidden).toBe(false);
  });
  it('stays in Simple with a changed value, also while it is set back', () => {
    const f = draw({ on: true }, 'simple');
    expect(f.more.hidden).toBe(false);
    f.box.checked = false;
    f.box.on.get('change')!();
    expect(f.more.hidden).toBe(false); // not from under the control; gone when the form is drawn again
  });
});

describe('focus after switching', () => {
  it('a hidden page goes Home; other pages stay', () => {
    const at = (screen: 'start' | 'test' | 'shootout' | 'scorecard' | 'quick', testId: string | null = null, playlistRunning = false) => pageHidden('simple', { screen, testId, playlistRunning });
    for (const id of FILMING) expect(at('test', id), id).toBe(true);
    expect(at('test', 'pixels')).toBe(false);
    expect(at('shootout')).toBe(true);
    expect(at('shootout', null, true)).toBe(false);
    for (const s of ['start', 'scorecard', 'quick'] as const) expect(at(s)).toBe(false);
    expect(pageHidden('advanced', { screen: 'test', testId: 'latency-flash', playlistRunning: false })).toBe(false);
  });
  it('the Menu gives the controller the current side of the switch', () => {
    const buttons = ['simple', 'advanced'].map((v) => {
      const attrs = new Set<string>();
      return { attrs, dataset: { view: v }, setAttribute: () => undefined, toggleAttribute: (n: string, on: boolean) => { if (on) attrs.add(n); else attrs.delete(n); } };
    });
    applyView({ querySelectorAll: (s: string) => (s === '[data-view]' ? buttons : []) } as unknown as ParentNode, 'advanced');
    expect(buttons.map((b) => b.attrs.has('data-pad-default'))).toEqual([false, true]);
  });
  it('after going Home the controller lands on Quick check, not on the hidden Favourites tile', () => {
    const doc: { activeElement: unknown } = { activeElement: null };
    const el = (hidden: boolean) => {
      const e = { tagName: 'BUTTON', hidden, checkVisibility: () => !e.hidden, hasAttribute: () => false, scrollIntoView: () => undefined, classList: { add() {}, remove() {} }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1, height: 1 }), focus: () => { doc.activeElement = e; }, isConnected: true };
      return e;
    };
    const quick = el(false); const fav = el(true);
    const rootOf = (els: unknown[]) => ({ querySelectorAll: () => els }) as unknown as HTMLElement;
    const start = rootOf([fav, quick]);
    const nav = new PadNav(() => ({ key: PAGE_LAYER, root: start }), doc, () => panelPage({ screen: 'start', quickRunning: false }, (id) => (id === 'start' ? start : (quick as unknown as HTMLElement))));
    nav.arm();
    nav.sync();
    expect(doc.activeElement).toBe(quick);
  });
  it('the Favourite hint goes with favourites', () => {
    const b = defaultSettings().bindings;
    const labels = (favourite: boolean) => hintsFor('panel', 'xbox', b, { kind: 'row', favourite }).map((h) => h.label);
    expect(labels(true)).toContain('Favourite');
    expect(labels(false)).not.toContain('Favourite');
  });
});
