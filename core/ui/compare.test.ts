// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { DeviceScorecard, ScoreEntry } from '../types';
import { compareSubjects, subjectOf } from './compare';
import { daysOf, dayOf, setDayTag } from './history';
import { compareModel, graphicFileName, layoutOf, singleModel } from './score-graphic';

const local = (y: number, mo: number, d: number, hh = 12): string => new Date(y, mo - 1, d, hh, 0, 0).toISOString();
let n = 0;
const ent = (at: string, kind: ScoreEntry['kind'], data: Record<string, unknown>): ScoreEntry => ({ id: `e${n++}`, at, kind, data });
const fov = (method: 'A' | 'B', h: number, ppd: number): Record<string, unknown> => ({ method, hDeg: h, vDeg: h / 2, dDeg: h * 1.1, ppd });

const cardA: DeviceScorecard = {
  deviceKey: 'a', deviceName: 'Glasses A',
  entries: [
    ent(local(2026, 12, 1), 'quick-check', { issues: 2, measuredHz: 59.9, missed: 6 }),
    ent(local(2026, 12, 1, 13), 'fov', fov('B', 46, 40)),
    ent(local(2026, 12, 1, 14), 'colour', { deAvg: 3.2, deMax: 6 }),
    ent(local(2026, 12, 8), 'quick-check', { issues: 0, measuredHz: 119.9, missed: 0 }),
    ent(local(2026, 12, 8, 13), 'retention', { burnSec: 60, blockPx: 200, greyCode: 100, matches: [], ghostGoneSec: null, method: 'observed' }),
  ],
};
const cardB: DeviceScorecard = {
  deviceKey: 'b', deviceName: 'Glasses B',
  entries: [
    ent(local(2026, 12, 8), 'quick-check', { issues: 1, measuredHz: 90, missed: 2 }),
    ent(local(2026, 12, 8, 13), 'fov', fov('A', 52, 35)),
    ent(local(2026, 12, 8, 14), 'colour', { deAvg: 1.5, deMax: 3 }),
    ent(local(2026, 12, 8, 15), 'retention', { burnSec: 60, blockPx: 200, greyCode: 100, matches: [], ghostGoneSec: 20, method: 'observed' }),
  ],
};
const row = (rows: ReturnType<typeof compareSubjects>, id: string) => rows.find((r) => r.id === id)!;

describe('history', () => {
  it('groups by day, newest first, with the tag', () => {
    const tagged = setDayTag([cardA], 'a', dayOf(local(2026, 12, 1)), 'firmware 2.1')[0];
    const g = daysOf(tagged.entries);
    expect(g.map((x) => x.day)).toEqual([dayOf(local(2026, 12, 8)), dayOf(local(2026, 12, 1))]);
    expect(g[1].tag).toBe('firmware 2.1');
    expect(g[0].tag).toBe('');
    expect(g[1].entries.every((e) => e.data.tag === 'firmware 2.1')).toBe(true);
    expect(g[0].entries[0].at >= g[0].entries[1].at).toBe(true);
  });
  it('removes the tag when cleared and leaves other days alone', () => {
    const t = setDayTag([cardA], 'a', dayOf(local(2026, 12, 1)), 'x');
    const c = setDayTag(t, 'a', dayOf(local(2026, 12, 1)), '  ');
    expect(c[0].entries.some((e) => 'tag' in e.data)).toBe(false);
    expect(setDayTag([cardA], 'a', dayOf(local(2026, 12, 1)), 'x')[0].entries.filter((e) => e.data.tag).length).toBe(3);
  });
});

describe('compare', () => {
  it('compares two devices with direction', () => {
    const rows = compareSubjects(subjectOf(cardA, dayOf(local(2026, 12, 8))), subjectOf(cardB, dayOf(local(2026, 12, 8))));
    expect(row(rows, 'hz')).toMatchObject({ aText: '119.90 Hz', bText: '90.00 Hz', diffText: '−29.90 Hz', verdict: 'worse', cls: 'measured' });
    expect(row(rows, 'missed').verdict).toBe('worse');
    expect(row(rows, 'issues')).toMatchObject({ verdict: 'worse', cls: 'observed' });
    expect(row(rows, 'deAvg')).toMatchObject({ aText: '-', hasA: false });
    expect(row(rows, 'ghost')).toMatchObject({ aText: 'not gone', bText: '20 s', verdict: 'better', diffText: '-', cls: 'observed' });
    expect(row(rows, 'fovH').cls).toBe('observed');
  });
  it('compares the same device on two days', () => {
    const rows = compareSubjects(subjectOf(cardA, dayOf(local(2026, 12, 1))), subjectOf(cardA, dayOf(local(2026, 12, 8))));
    expect(row(rows, 'hz')).toMatchObject({ verdict: 'better', diffText: '+60.00 Hz' });
    expect(row(rows, 'missed')).toMatchObject({ verdict: 'better', diffText: '−6' });
    expect(row(rows, 'fovH')).toMatchObject({ bText: '-', diffText: '-', verdict: '', cls: 'measured' });
  });
  it('lower dE is better, equal values are the same', () => {
    const rows = compareSubjects(subjectOf(cardB), subjectOf(cardA));
    expect(row(rows, 'deAvg').verdict).toBe('worse');
    expect(row(compareSubjects(subjectOf(cardA), subjectOf(cardA)), 'hz').verdict).toBe('same');
  });
  it('leaves rows out when neither side has data', () => {
    expect(compareSubjects(subjectOf({ deviceKey: 'z', deviceName: 'z', entries: [] })).length).toBe(0);
  });
});

describe('score graphic model', () => {
  it('single model keeps only rows with values', () => {
    const m = singleModel(subjectOf(cardA), new Date(2026, 11, 16));
    expect(m.rows.every((r) => r.hasA)).toBe(true);
    expect(m.madeOn).toBe('2026-12-16');
    expect(m.colB).toBeUndefined();
  });
  it('compare model and layout fit in 1080', () => {
    const m = compareModel(subjectOf(cardA), subjectOf(cardB));
    const L = layoutOf(m);
    expect(L.panel.y).toBeGreaterThanOrEqual(0);
    expect(L.panel.y + L.panel.h).toBeLessThanOrEqual(1080);
    expect(L.rowH).toBeGreaterThanOrEqual(30);
  });
  it('builds a safe file name', () => {
    expect(graphicFileName({ ...singleModel(subjectOf(cardA)), title: 'A/B: "x"' }, 'uhd')).toMatch(/^GGXR [^<>:"/\\|?*]+ 3840x2160\.png$/);
  });
});
