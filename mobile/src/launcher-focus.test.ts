// SPDX-License-Identifier: GPL-3.0-only
// The controller's default focus on the Android launcher's tabs.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PadNav, PAGE_LAYER } from '../../core/ui/padfocus';
import { launcherPage } from './launcher-pad';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const TABS = Array.from(html.matchAll(/data-tab="([a-z]+)"/g), (m) => m[1]);

function rig() {
  const doc: { activeElement: { id: string } | null } = { activeElement: null };
  const state = { tab: TABS[0], output: false };
  const control = (id: string, tab: string) => {
    const e = {
      id, tagName: 'BUTTON', isConnected: true, clicks: 0,
      checkVisibility: () => state.tab === tab, hasAttribute: () => false, scrollIntoView: () => undefined,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
      classList: { add: () => undefined, remove: () => undefined },
      focus: () => { doc.activeElement = e; }, click: () => { e.clicks++; },
    };
    return e;
  };
  const pages = new Map(TABS.map((t) => [`page-${t}`, [control(`${t}-1`, t), control(`${t}-2`, t)]]));
  const rootOf = (els: () => unknown[]) => ({ querySelectorAll: els }) as unknown as HTMLElement;
  const all = rootOf(() => [...pages.values()].flat());
  const nav = new PadNav(() => ({ key: PAGE_LAYER, root: all }), doc, () => launcherPage(state.tab, state.output, (id) => rootOf(() => pages.get(id)!)));
  return { doc, nav, state, pages, at: () => doc.activeElement?.id };
}

describe('launcher default focus', () => {
  it('each tab gets its first control', () => {
    expect(TABS).toEqual(['tests', 'display', 'results', 'media', 'more']);
    for (const t of TABS) expect(html).toContain(`id="page-${t}"`);
    const r = rig();
    r.nav.arm();
    for (const t of TABS) {
      r.state.tab = t;
      r.nav.sync();
      expect(r.at()).toBe(`${t}-1`);
    }
  });
  it('the first A opens the first test', () => {
    const r = rig();
    r.nav.arm();
    r.nav.sync();
    expect(r.nav.activate()).toBe(true);
    expect(r.pages.get('page-tests')![0].clicks).toBe(1);
  });
  it('does not move an existing focus, and does nothing under the external display control panel', () => {
    const r = rig();
    r.pages.get('page-tests')![1].focus();
    r.nav.arm();
    r.nav.sync();
    expect(r.at()).toBe('tests-2');
    const o = rig();
    o.state.output = true;
    o.nav.arm();
    o.nav.sync();
    expect(o.doc.activeElement).toBeNull();
    o.state.output = false;
    o.nav.sync();
    expect(o.at()).toBe('tests-1');
  });
});
