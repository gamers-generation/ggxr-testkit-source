// SPDX-License-Identifier: GPL-3.0-only
// Estimated power in the scorecard, Compare, the graphic and the Quick check report, with the toggle on and off.
import { describe, expect, it } from 'vitest';
import type { DeviceScorecard, ScoreEntry } from '../types';
import { ADDED_DRAW_NOTE, SERIES_CELL_NOTE, classOfPower, isPowerData, powerLatest, powerReport, splitPower, wattsText, type PowerData } from './data';
import { PowerCardStore, type CardStore } from './store';
import { cardsToJson, classOfEntry, devicesCsv, entriesCsv, entryFromEvent, parseCardsText } from '../ui/scorecard';
import { compareSubjects, subjectOf } from '../ui/compare';
import { compareModel, layoutOf, singleModel } from '../ui/score-graphic';
import { reportHtml, reportJson } from '../ui/quickreport';
import { analyse, type QuickInput } from '../ui/quickcheck';

const st = (watts: number, plusMinus: number) => ({ watts, plusMinus, updates: 9, seconds: 90 });
const D = {
  battery: { source: 'battery', platform: 'android', ...st(9, 0.3) },
  gpu: { source: 'gpu', platform: 'windows', gpu: 'RTX', ...st(20, 1) },
  added: { source: 'added-draw', platform: 'windows', outcome: 'value', watts: 2.8, plusMinus: 0.4, without: st(9, 0.3), with: st(11.8, 0.3), pattern: 'grey', warnings: [] },
  small: { source: 'added-draw', platform: 'windows', outcome: 'too-small', plusMinus: 0.6, without: st(9, 0.3), with: st(9.2, 0.3), pattern: 'grey', warnings: [] },
  meter: { source: 'meter', watts: 2.1 },
} satisfies Record<string, PowerData>;
let n = 0;
const pe = (d: PowerData): ScoreEntry => { n++; return { id: `p${n}`, at: `2026-12-18T10:00:${String(n % 60).padStart(2, '0')}.000Z`, kind: 'power', data: { ...d } }; };
const timing: ScoreEntry = { id: 't', at: '2026-12-01T10:00:00.000Z', kind: 'timing', data: { hz: 120 } };
const cardOf = (key: string, ...e: ScoreEntry[]): DeviceScorecard => ({ deviceKey: key, deviceName: key, entries: [timing, ...e] });

describe('power entries', () => {
  it('have their own class; only the meter is measured', () => {
    for (const d of [D.battery, D.gpu, D.added, D.small]) expect(classOfEntry(pe(d))).toBe('estimated');
    expect(classOfEntry(pe(D.meter))).toBe('measured');
    expect(classOfPower({ source: 'anything' })).toBe('estimated');
  });
  it('are validated on load and cannot come from a test', () => {
    expect(isPowerData({ ...D.added, watts: undefined })).toBe(false);
    expect(isPowerData({ ...D.small, watts: 0.2 })).toBe(false);
    expect(isPowerData({ source: 'meter', watts: -1 })).toBe(false);
    expect(isPowerData({ source: 'battery', platform: 'windows', watts: 9 })).toBe(false);
    expect(entryFromEvent({ event: 'score:power', data: D.meter })).toBeNull();
    const bad: ScoreEntry = { ...pe(D.meter), data: { source: 'meter', watts: 'x' } };
    expect(parseCardsText(JSON.stringify({ version: 1, devices: [cardOf('a', bad)] }))[0].entries).toHaveLength(1);
  });
  it('rounds the uncertainty up', () => {
    expect(wattsText(2.84, 0.41)).toBe('2.8 ± 0.5 W');
    expect(wattsText(2, 0.3)).toBe('2.0 ± 0.3 W');
  });
  it('keep the newest of each kind and the notes', () => {
    const c = cardOf('a', pe(D.meter), pe(D.battery), pe(D.added), pe({ ...D.meter, watts: 2.4 }));
    expect(powerLatest(c)?.meter?.watts).toBe(2.4);
    const r = powerReport(powerLatest(c));
    expect(r.rows.map((x) => [x.label, x.value, x.cls])).toEqual([
      ['Device power, on battery', '9.0 ± 0.3 W', 'estimated'], ['Estimated added draw', '2.8 ± 0.4 W', 'estimated'], ['Measured with a meter', '2.4 W', 'measured']]);
    expect(r.notes).toEqual([ADDED_DRAW_NOTE, SERIES_CELL_NOTE]);
  });
});

describe('compare and graphic', () => {
  const row = (rows: ReturnType<typeof compareSubjects>, id: string) => rows.find((r) => r.id === id)!;
  const cmp = (a: ScoreEntry[], b: ScoreEntry[]) => compareSubjects(subjectOf(cardOf('a', ...a)), subjectOf(cardOf('b', ...b)));
  it('keeps the meter apart from the estimate and gives no verdict', () => {
    const rows = cmp([pe(D.added), pe(D.meter)], [pe({ ...D.added, watts: 5 }), pe({ ...D.meter, watts: 3.1 })]);
    expect(row(rows, 'powerAdded')).toMatchObject({ aText: '2.8 ± 0.4 W', bText: '5.0 ± 0.4 W', diffText: '+2.2 ± 0.6 W', verdict: '', cls: 'estimated' });
    expect(row(rows, 'powerMeter')).toMatchObject({ aText: '2.1 W', bText: '3.1 W', diffText: '+1.0 W', verdict: '', cls: 'measured' });
  });
  it('a difference inside the uncertainty has no number', () => {
    expect(row(cmp([pe(D.added)], [pe({ ...D.added, watts: 3 })]), 'powerAdded').diffText).toBe('too small to measure');
    expect(row(cmp([pe(D.added)], [pe(D.small)]), 'powerAdded')).toMatchObject({ bText: 'too small to measure', diffText: '-', hasB: true, verdict: '' });
  });
  it('does not subtract results from another platform or pattern', () => {
    expect(row(cmp([pe(D.added)], [pe({ ...D.added, platform: 'android', watts: 9 })]), 'powerAdded').diffText).toBe('-');
    expect(row(cmp([pe(D.added)], [pe({ ...D.added, pattern: 'white', watts: 9 })]), 'powerAdded').diffText).toBe('-');
  });
  it('the graphic carries the caveat and still fits', () => {
    const a = subjectOf(cardOf('a', pe(D.added), pe(D.battery)));
    expect(singleModel(a).notes).toEqual([ADDED_DRAW_NOTE, SERIES_CELL_NOTE]);
    const L = layoutOf(compareModel(a, a));
    expect(L.panel.y).toBeGreaterThanOrEqual(0);
    expect(L.panel.y + L.panel.h).toBeLessThanOrEqual(1080);
    expect(singleModel(subjectOf(cardOf('a')))).not.toHaveProperty('notes');
  });
});

describe('toggle off', () => {
  const mem = (list: DeviceScorecard[] = []): CardStore & { list: DeviceScorecard[] } => ({ list, load() { return this.list; }, set(l) { this.list = l; } });
  const mentions = (x: unknown): boolean => /power|watt|±|meter/i.test(typeof x === 'string' ? x : JSON.stringify(x));
  const old = (): DeviceScorecard[] => [cardOf('a', pe(D.added), pe(D.meter)), cardOf('b')];

  it('hides power everywhere, even when an old scorecard file contains it', () => {
    const cards = new PowerCardStore(mem(old()), mem(), () => false).load();
    for (const x of [cards, cardsToJson(cards), devicesCsv(cards), entriesCsv(cards), compareSubjects(subjectOf(cards[0]), subjectOf(cards[1])), singleModel(subjectOf(cards[0]))]) expect(mentions(x)).toBe(false);
    expect(devicesCsv(cards, true)).toContain('measured with a meter (W)');
  });
  it('the scorecard file never holds power; the results come back when it is turned on', () => {
    let on = true;
    const main = mem(); const pw = mem();
    const s = new PowerCardStore(main, pw, () => on);
    s.save(old());
    expect(mentions(main.list)).toBe(false);
    expect(s.load()[0].entries).toHaveLength(3);
    on = false;
    expect(mentions(s.load())).toBe(false);
    s.save(s.load().map((c) => ({ ...c, deviceName: 'New name' })));
    on = true;
    expect(s.load()[0].deviceName).toBe('New name');
    expect(s.load()[0].entries).toHaveLength(3);
    s.save(s.load().map((c) => ({ ...c, entries: c.entries.filter((e) => e.kind !== 'power') })));
    expect(s.load()[0].entries).toHaveLength(1); // deleting works while it is on
  });
  it('power found in an old file or an import is kept, out of sight', () => {
    let on = false;
    const s = new PowerCardStore(mem(old()), mem(), () => on);
    s.save([...s.load(), cardOf('c', pe(D.meter))]);
    expect(mentions(s.load())).toBe(false);
    on = true;
    expect(s.load().map((c) => c.entries.length)).toEqual([3, 1, 2]);
  });
  it('a device that only has power results does not show up', () => {
    const main = mem();
    const s = new PowerCardStore(main, mem(), () => true);
    s.save([{ deviceKey: 'x', deviceName: 'x', entries: [pe(D.added)] }]);
    expect(main.list).toEqual([]);
    expect(s.load()).toHaveLength(1);
  });
  it('old reports without power load unchanged', () => {
    const text = JSON.stringify({ version: 1, devices: [cardOf('a')] });
    expect(parseCardsText(text)[0]).toEqual(cardOf('a'));
    expect(splitPower(parseCardsText(text)).power).toEqual([]);
  });
  it('the Quick check report has the section only when it is passed', () => {
    const i: QuickInput = { display: { name: 'G', pixels: { width: 1920, height: 1080 }, refreshRate: 60, scaleFactor: 1, colorDepth: 24, primary: true, hdr: false }, measured: null, answers: {}, completed: true };
    const r = analyse(i);
    const meta = { at: '2026-12-18T10:00:00.000Z' };
    expect(reportHtml(i, r, meta)).not.toMatch(/Estimated power/);
    expect(reportJson(i, r, meta)).not.toHaveProperty('power');
    const power = powerReport(powerLatest(cardOf('a', pe(D.added))));
    const html = reportHtml(i, r, { ...meta, power });
    for (const t of ['Estimated added draw', '>estimated<', 'exact consumption']) expect(html).toContain(t);
    expect(reportJson(i, r, { ...meta, power })).toHaveProperty('power');
  });
});
