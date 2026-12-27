// SPDX-License-Identifier: GPL-3.0-only
// Settings disclosure: every view keeps at most 3 main settings, the rest sit under "More options", and a setting that
// has no effect in some state is hidden in that state.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ParamSpec, TestManifest } from '../types';
import { defaultParams, isShown, moreState, resetParams, shownParams } from '../runner/params';
import { adjustable } from '../runner/padadjust';
import { CATALOG_IDS } from './catalog';

const here = path.dirname(fileURLToPath(import.meta.url));
const manifests: TestManifest[] = readdirSync(here, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) =>
  readdirSync(path.join(here, d.name), { withFileTypes: true })
    .map((t) => path.join(here, d.name, t.name, 'manifest.json'))
    .filter((f) => existsSync(f))
    .map((f) => JSON.parse(readFileSync(f, 'utf8')) as TestManifest));
const byId = new Map(manifests.map((m) => [m.id, m]));
const specsOf = (id: string): ParamSpec[] => byId.get(id)!.params ?? [];
const keys = (id: string, values: Record<string, unknown> = {}): string[] => shownParams(specsOf(id), values).map((s) => s.key);

describe('every manifest', () => {
  it('finds the tests and suites', () => {
    expect(manifests.length).toBeGreaterThan(30);
    for (const id of CATALOG_IDS) expect(byId.has(id), id).toBe(true);
  });

  it('has at most 3 main settings', () => {
    for (const m of manifests) expect((m.params ?? []).filter((s) => !s.advanced).map((s) => s.key).length, m.id).toBeLessThanOrEqual(3);
  });

  it('showIf names another setting of the same view and a value it can have', () => {
    for (const m of manifests) for (const s of m.params ?? []) {
      if (!s.showIf) continue;
      const other = (m.params ?? []).find((x) => x.key === s.showIf!.key);
      expect(other && other !== s, `${m.id}.${s.key}`).toBeTruthy();
      for (const v of [s.showIf.equals].flat()) {
        if (other!.type === 'select') expect(other!.options.map((o) => o.value), `${m.id}.${s.key}`).toContain(v);
        else expect(typeof v, `${m.id}.${s.key}`).toBe(typeof defaultParams([other!])[other!.key]);
      }
    }
  });

  it('actions are buttons, not stored values', () => {
    for (const m of manifests) for (const s of m.params ?? []) {
      expect(s.label, `${m.id}.${s.key}`).not.toMatch(/tick to run/i);
      if (s.type === 'action') expect(s.key in defaultParams(m.params)).toBe(false);
    }
    expect(specsOf('dead-pixel-hunt').filter((s) => s.type === 'action').map((s) => s.key)).toEqual(['exportMarks', 'clearMarks']);
    expect(adjustable(specsOf('dead-pixel-hunt')).map((s) => s.key)).not.toContain('clearMarks');
  });

  it('every listed entry has one plain sentence under its title', () => {
    for (const id of CATALOG_IDS) {
      const s = byId.get(id)!.summary ?? '';
      expect(s, id).toMatch(/^[A-Z][^.#()]{15,100}\.$/);
    }
  });

  it('players: Playlist and Volume are main; Loop, Mute and the ID card are not, and the ID card starts off', () => {
    const main = (id: string): string[] => specsOf(id).filter((s) => !s.advanced).map((s) => s.key);
    expect(main('movie-player')).toEqual(['filter', 'volume']);
    expect(main('music-player')).toEqual(['filter', 'volume']);
    expect(defaultParams(specsOf('movie-player')).idCard).toBe(false);
  });
});

describe('showIf', () => {
  it('custom speed only when Speed is Custom', () => {
    for (const id of ['pursuit', 'sync-track', 'persistence']) {
      expect(keys(id), id).not.toContain('customSpeed');
      expect(keys(id, { speed: 'custom' }), id).toContain('customSpeed');
    }
  });
  it('patch window area and surround only in window mode; the custom list only for the custom set', () => {
    expect(keys('patch-sequencer')).not.toContain('windowArea');
    expect(keys('patch-sequencer')).not.toContain('custom');
    expect(keys('patch-sequencer', { mode: 'window', set: 'custom' })).toEqual(expect.arrayContaining(['windowArea', 'surround', 'custom']));
  });
  it('schedule interval, latency patch and retention burn options', () => {
    expect(keys('latency-flash')).toEqual(['mode', 'holdMs', 'schedule', 'rapid']);
    expect(keys('latency-flash', { schedule: true, mode: 'corner' })).toEqual(['mode', 'corner', 'patchPx', 'holdMs', 'schedule', 'intervalMs', 'rapid']);
    expect(keys('image-retention', { startPhase: 'check' })).toEqual(['greyCode', 'startPhase']);
  });
  it('a list means any of these values', () => {
    expect(keys('reflections')).toContain('size');
    expect(keys('reflections')).not.toContain('width');
    expect(keys('reflections', { shape: 'stray' })).toEqual(['shape', 'inverse', 'width', 'height']);
  });
  it('a child of a hidden setting is hidden too', () => {
    const specs: ParamSpec[] = [
      { key: 'a', label: 'a', type: 'boolean', default: false },
      { key: 'b', label: 'b', type: 'boolean', default: true, showIf: { key: 'a', equals: true } },
      { key: 'c', label: 'c', type: 'boolean', default: true, showIf: { key: 'b', equals: true } },
    ];
    expect(isShown(specs[2], specs, {})).toBe(false);
    expect(isShown(specs[2], specs, { a: true })).toBe(true);
  });
});

describe('More options', () => {
  it('counts what it holds now and marks a changed value', () => {
    const specs = specsOf('patch-sequencer');
    const values = defaultParams(specs);
    expect(moreState(specs, values)).toEqual({ count: 3, changed: false });
    values.loop = false;
    expect(moreState(specs, values)).toEqual({ count: 3, changed: true });
    values.mode = 'window';
    expect(moreState(specs, values).count).toBe(5);
  });
  it('Reset puts every setting back and says which changed', () => {
    const specs = specsOf('movie-player');
    const values = { ...defaultParams(specs), idCard: true, volume: 0.2 };
    expect(resetParams(specs, values).sort()).toEqual(['idCard', 'volume']);
    expect(values).toEqual(defaultParams(specs));
  });
});
