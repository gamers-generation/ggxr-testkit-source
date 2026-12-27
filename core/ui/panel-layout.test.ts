// SPDX-License-Identifier: GPL-3.0-only
// The panel's layout, read from its markup: the top bar, what the Menu holds, one main test button, and that the
// controller treats the Menu as a menu (Back closes it, focus stays inside).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { backStep } from './padback';
import { hintsFor, defaultSettings, MAX_HINTS } from '../runner/padconfig';

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const html = read('../panel.html');
const ts = read('./panel.ts');
const between = (a: string, b: string): string => html.slice(html.indexOf(a), html.indexOf(b));
const buttons = (part: string): string[] => [...part.matchAll(/<button[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);

describe('top bar', () => {
  it('is Home, Target, Swap displays, LAN (only while on), Scorecard, Menu', () => {
    expect(buttons(between('<header id="topbar">', '</header>'))).toEqual(['home-btn', 'display-btn', 'swap-btn', 'lan-state', 'scorecard-btn', 'menu-btn']);
    expect(html).toMatch(/id="lan-state"[^>]*hidden/);
  });
  it('the Menu holds the rest', () => {
    expect(buttons(between('<div id="menu-pop"', '<div id="display-pop"'))).toEqual(['view-simple', 'view-advanced', 'media-btn', 'shootout-btn', 'lan-btn', 'pad-chip', 'updates-btn', 'about-btn']);
  });
  it('every popover is a controller menu layer', () => {
    const menus = /const MENUS = \[([^\]]+)\]/.exec(ts)![1];
    for (const id of ['menu-pop', 'display-pop', 'media-pop', 'lan-pop', 'about-pop']) {
      expect(html).toContain(`id="${id}"`);
      expect(menus).toContain(`'${id}'`);
    }
  });
  it('Back closes the Menu before anything else on the page', () => {
    expect(backStep({ engaged: false, dialog: false, menu: true, screen: 'test', focusInList: false, search: false })).toBe('close-menu');
  });
});

describe('test page', () => {
  it('has one main button and no Remote toggle', () => {
    expect(html).toContain('id="btn-open"');
    for (const gone of ['btn-close', 'remote-btn', 'pad-close']) expect(html).not.toContain(`id="${gone}"`);
  });
});

describe('footer hints', () => {
  const b = defaultSettings().bindings;
  it('are at most 5 and leave out Swap displays when it is not possible', () => {
    for (const swap of [true, false]) {
      const h = hintsFor('panel', 'xbox', b, { kind: 'row', back: true, views: true, swap });
      expect(h.length).toBeLessThanOrEqual(MAX_HINTS);
      if (!swap) expect(h.map((x) => x.label)).not.toContain('Swap displays');
    }
    expect(hintsFor('panel', 'xbox', b, { kind: 'button' }).map((x) => x.label)).toContain('Swap displays');
  });
});
