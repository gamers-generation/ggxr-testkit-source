// SPDX-License-Identifier: GPL-3.0-only
// View: Simple | Advanced on Android: the same table as the panel, the Tests tab and the saved default.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { discoverTests } from '../../core/runner/loader';
import { buildGroups } from '../../core/ui/order';
import { firstView, readView, saveView, visibleGroups } from '../../core/ui/viewmode';
import { launcherPage, launcherTestIds } from './launcher-pad';
import { LocalScorecard, savedCards, STORE_KEY } from './scores';

const entries = discoverTests();
const known = new Set(entries.map((e) => e.manifest.id));
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const kv = () => {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
};

describe('Android parity', () => {
  it('the Tests tab lists what the panel lists, in both views', () => {
    for (const view of ['simple', 'advanced'] as const) {
      const panel = visibleGroups(buildGroups(entries, [], { maxTouchPoints: 5 }), view).flatMap((g) => g.ids).filter((id) => id !== 'sync-slate');
      expect(launcherTestIds((id) => known.has(id), view), view).toEqual(panel);
    }
  });
  it('previous / next keeps a hidden tool that is running', () => {
    expect(launcherTestIds((id) => known.has(id), 'simple')).not.toContain('latency-flash');
    expect(launcherTestIds((id) => known.has(id), 'simple', 'latency-flash')).toContain('latency-flash');
  });
  it('the switch is at the top of More; Measure and Connect to PC are marked', () => {
    const more = html.slice(html.indexOf('id="page-more"'));
    expect(more.indexOf('data-view="simple"')).toBeGreaterThan(0);
    expect(more.indexOf('data-view="advanced"')).toBeLessThan(more.indexOf('>Controller<'));
    for (const id of ['tab-measure', 'tab-connect']) expect(html).toMatch(new RegExp(`id="${id}" data-adv="(measure|connect-pc)"`));
  });
  it('the controller default on a tab is the marked control', () => {
    const el = (mark: boolean) => ({ disabled: false, hasAttribute: (a: string) => mark && a === 'data-pad-default', checkVisibility: () => true });
    const els = [el(false), el(true)];
    const page = launcherPage('more', false, () => ({ querySelectorAll: () => els }) as unknown as HTMLElement);
    expect(page.main!()).toBe(els[1]);
  });
  it('a fresh install starts Simple, one with a saved scorecard Advanced, and the choice is kept', () => {
    const s = kv();
    expect(firstView({ scorecards: savedCards(s) })).toBe('simple');
    new LocalScorecard(s, () => ({ label: 'Phone', pixels: { width: 1, height: 1 } })).file({ id: 'e1', at: '2026-01-01T00:00:00Z', kind: 'note', data: { text: 'x' } });
    expect(firstView({ scorecards: savedCards(s) })).toBe('advanced');
    const saved = s.data.get(STORE_KEY);
    saveView(s, 'simple');
    expect(readView(s)).toBe('simple');
    expect(s.data.get(STORE_KEY)).toBe(saved);
  });
});
