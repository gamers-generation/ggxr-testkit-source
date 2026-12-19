// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { DeviceScorecard, ScoreEntry } from '../types';
import {
  ScoreIngestor, addEntry, cardsToJson, csvCell, deleteEntry, deviceKeyOf, devicesCsv, entriesCsv, entryFromEvent,
  classOfKind, entrySummary, legacyFovToResult, measuredOf, mergeCards, parseCardsText, parseCsv, type TargetInfo,
} from './scorecard';

const target: TargetInfo = {
  label: 'Display 2', pixels: { width: 1920, height: 1080 },
  identity: { productCode: 'VIT0120', serialMasked: '***1234', model: 'Beast', makerName: 'VITURE', nativeMode: { width: 1920, height: 1080, hz: 120 } },
};
const targetNoId: TargetInfo = { label: 'Generic PnP Monitor', pixels: { width: 2560, height: 1440 } };

const fovResultEvent = {
  key: 'k', readings: [{}, {}, {}],
  result: { fovH: 46.2, fovV: 27.1, fovD: 52, ppd: 41.5, frameW: 1920, frameH: 1080, equivalent: { widthCm: 1, heightCm: 1, diagIn: 120, distM: 4 } },
};

describe('device key', () => {
  it('uses product code + masked serial when known', () => expect(deviceKeyOf(target)).toBe('VIT0120|***1234'));
  it('falls back to label + resolution', () => expect(deviceKeyOf(targetNoId)).toBe('Generic PnP Monitor 2560x1440'));
});

describe('score events', () => {
  it('maps score:* kinds', () => {
    const e = entryFromEvent({ event: 'score:spl', data: { db: 71.5, weighting: 'A' } }, 'spl-log')!;
    expect(e.kind).toBe('spl');
    expect(e.testId).toBe('spl-log');
    expect(e.data.db).toBe(71.5);
  });
  it('maps score:fov and unknown kinds to note', () => {
    expect(entryFromEvent({ event: 'score:fov', data: { hDeg: 40 } })!.kind).toBe('fov');
    const n = entryFromEvent({ event: 'score:weird', data: { a: 1 } })!;
    expect(n.kind).toBe('note');
    expect(n.data.event).toBe('score:weird');
  });
  it('maps legacy fov-result to method A', () => {
    const r = legacyFovToResult(fovResultEvent)!;
    expect(r).toMatchObject({ method: 'A', hDeg: 46.2, vDeg: 27.1, dDeg: 52, ppd: 41.5, screenPx: { w: 1920, h: 1080 }, readings: 3 });
    expect(r.equivalentScreen).toEqual({ diagIn: 120, atM: 4 });
    const e = entryFromEvent({ event: 'fov-result', data: fovResultEvent })!;
    expect(e.kind).toBe('fov');
    expect(e.data.method).toBe('A');
  });
  it('ignores other events and broken fov-result', () => {
    expect(entryFromEvent({ event: 'mounted', data: {} })).toBeNull();
    expect(entryFromEvent({ event: 'fov-result', data: { result: {} } })).toBeNull();
  });
});

describe('ingestor', () => {
  function rig() {
    const filed: ScoreEntry[] = [];
    const timers: { fn: () => void; ms: number; id: number }[] = [];
    let id = 0;
    const ing = new ScoreIngestor({
      file: (e) => filed.push(e),
      setTimeout: (fn, ms) => { timers.push({ fn, ms, id: ++id }); return id; },
      clearTimeout: (h) => { const i = timers.findIndex((t) => t.id === h); if (i >= 0) timers.splice(i, 1); },
    });
    return { ing, filed, fire: () => { for (const t of timers.splice(0)) t.fn(); } };
  }
  it('files score events at once', () => {
    const r = rig();
    r.ing.push({ event: 'score:fov', data: { hDeg: 1 } });
    r.ing.push({ event: 'fov-result', data: fovResultEvent });
    expect(r.filed.map((e) => e.kind)).toEqual(['fov', 'fov']);
  });
  it('drops the legacy spl when score:spl accompanies it', () => {
    const r = rig();
    r.ing.push({ event: 'spl', data: { device: 'x', db: 70 } });
    r.ing.push({ event: 'score:spl', data: { device: 'x', db: 70 } });
    r.fire();
    expect(r.filed).toHaveLength(1);
    expect(r.filed[0].data.db).toBe(70);
  });
  it('files a lone legacy spl after the wait', () => {
    const r = rig();
    r.ing.push({ event: 'spl', data: { db: 65, weighting: 'A' } });
    expect(r.filed).toHaveLength(0);
    r.fire();
    expect(r.filed).toHaveLength(1);
    expect(r.filed[0].kind).toBe('spl');
  });
  it('two readings in a row are not merged away', () => {
    const r = rig();
    r.ing.push({ event: 'spl', data: { db: 60 } });
    r.ing.push({ event: 'score:spl', data: { db: 60 } });
    r.ing.push({ event: 'spl', data: { db: 61 } });
    r.ing.push({ event: 'score:spl', data: { db: 61 } });
    r.fire();
    expect(r.filed.map((e) => e.data.db)).toEqual([60, 61]);
  });
  it('flush files waiting readings', () => {
    const r = rig();
    r.ing.push({ event: 'spl', data: { db: 62 } });
    r.ing.flush();
    expect(r.filed).toHaveLength(1);
  });
});

describe('cards', () => {
  const mk = (): DeviceScorecard[] => {
    let cards: DeviceScorecard[] = [];
    cards = addEntry(cards, target, entryFromEvent({ event: 'score:fov', data: { method: 'B', hDeg: 45.5, vDeg: 26, dDeg: 51, ppd: 42, screenPx: { w: 1920, h: 1080 } }, at: new Date('2026-11-21T10:00:00Z') })!);
    cards = addEntry(cards, target, entryFromEvent({ event: 'score:spl', data: { db: 72, weighting: 'A', signal: 'pink' }, at: new Date('2026-11-21T10:05:00Z') })!);
    cards = addEntry(cards, targetNoId, entryFromEvent({ event: 'score:quick-check', data: { issues: 2, measuredHz: 59.98 } })!);
    return cards;
  };
  it('files entries under the right device', () => {
    const cards = mk();
    expect(cards).toHaveLength(2);
    expect(cards[0].deviceKey).toBe('VIT0120|***1234');
    expect(cards[0].deviceName).toBe('Beast');
    expect(cards[0].entries).toHaveLength(2);
    expect(cards[1].entries[0].kind).toBe('quick-check');
  });
  it('summarises the latest measured values', () => {
    const m = measuredOf(mk()[0]);
    expect(m.fov?.hDeg).toBe(45.5);
    expect(m.splReadings[0].db).toBe(72);
  });
  it('deletes an entry', () => {
    const cards = mk();
    const id = cards[0].entries[0].id;
    expect(deleteEntry(cards, cards[0].deviceKey, id)[0].entries.map((e) => e.id)).not.toContain(id);
  });
  it('round-trips through JSON', () => {
    const cards = mk();
    cards[0].claimed = { fovDeg: 50, nits: 4000, ppd: 55, hz: 120, notes: 'spec sheet, "Beast"\nline 2' };
    const back = parseCardsText(cardsToJson(cards));
    expect(back).toEqual(cards);
  });
  it('drops broken input', () => {
    expect(parseCardsText('not json')).toEqual([]);
    expect(parseCardsText(JSON.stringify([{ deviceKey: '' }, { deviceKey: 'a', entries: [{ id: 1 }] }]))).toEqual([{ deviceKey: 'a', deviceName: 'a', entries: [] }]);
  });
  it('merges imported cards without duplicating entries', () => {
    const cards = mk();
    const merged = mergeCards(cards, cards);
    expect(merged[0].entries).toHaveLength(2);
    const extra = addEntry([], target, entryFromEvent({ event: 'score:nits', data: { peak: 3000 } })!);
    expect(mergeCards(cards, extra)[0].entries).toHaveLength(3);
  });
});

describe('csv', () => {
  it('escapes commas, quotes, newlines and formulas', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('l1\nl2')).toBe('"l1\nl2"');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell(-3.5)).toBe('-3.5');
    expect(csvCell(undefined)).toBe('');
  });
  it('writes one row per device and reads back', () => {
    const cards: DeviceScorecard[] = [{
      deviceKey: 'k1', deviceName: 'Glasses, "Pro"\nv2', claimed: { fovDeg: 52, nits: 4000, hz: 120, notes: 'a,b' },
      entries: [{ id: '1', at: '2026-11-21T10:00:00Z', kind: 'fov', data: { method: 'B', hDeg: 45, vDeg: 25, dDeg: 50, ppd: 40 } }],
    }];
    const rows = parseCsv(devicesCsv(cards));
    expect(rows).toHaveLength(2);
    expect(rows[1][0]).toBe('Glasses, "Pro"\nv2');
    const col = (name: string) => rows[0].indexOf(name);
    expect(rows[1][col('claimed FOV (°)')]).toBe('52');
    expect(rows[1][col('measured H FOV (°)')]).toBe('45');
    expect(rows[1][col('claimed notes')]).toBe('a,b');
    expect(rows[1]).toHaveLength(rows[0].length);
  });
  it('writes the long entries format', () => {
    const cards = parseCardsText(cardsToJson([{ deviceKey: 'k', deviceName: 'n', entries: [{ id: '1', at: '2026-01-01T00:00:00Z', kind: 'note', data: { text: 'hello, "world"' } }] }]));
    const rows = parseCsv(entriesCsv(cards));
    expect(rows[1][3]).toBe('note');
    expect(JSON.parse(rows[1][6])).toEqual({ text: 'hello, "world"' });
  });
});

describe('mode, link and retention kinds', () => {
  const at = '2026-12-10T12:00:00Z';
  const mk = (kind: ScoreEntry['kind'], data: Record<string, unknown>): ScoreEntry => ({ id: kind, at, kind, data });
  it('files score:mode, score:link and score:retention as their own kinds', () => {
    for (const k of ['mode', 'link', 'retention']) expect(entryFromEvent({ event: `score:${k}`, data: {} })?.kind).toBe(k);
  });
  it('summarises them', () => {
    expect(entrySummary(mk('mode', { from: { w: 1920, h: 1080, hz: 60 }, to: { w: 1920, h: 1080, hz: 120 }, kept: true, measuredHz: 119.98 }))).toBe('Mode 1920×1080 @ 60 Hz to 1920×1080 @ 120 Hz, kept, measured 120 Hz');
    expect(entrySummary(mk('link', { output: 'DisplayPort', width: 3840, height: 1080, hz: 120, bitsPerColor: 10, hdr: false, sdrWhiteNits: 200 }))).toContain('10 bit, SDR, SDR white 200 nits');
    expect(entrySummary(mk('retention', { burnSec: 60, blockPx: 200, greyCode: 128, matches: [{ atSec: 5, step: 1, deltaCode: 3 }], ghostGoneSec: null, method: 'observed' }))).toBe('Retention: burn 60 s, 1 match, not gone');
  });
  it('reads them into measuredOf', () => {
    const m = measuredOf({ deviceKey: 'k', deviceName: 'n', entries: [
      mk('link', { output: 'HDMI', width: 1920, height: 1080, hz: 120, bitsPerColor: 8, hdr: false }),
      mk('retention', { burnSec: 30, blockPx: 100, greyCode: 100, matches: [], ghostGoneSec: 12, method: 'observed' }),
      mk('quick-check', { issues: 1, measuredHz: 119.9, missed: 4 }),
    ] });
    expect(m.link?.bitsPerColor).toBe(8);
    expect(m.retention?.ghostGoneSec).toBe(12);
    expect(m.missed).toBe(4);
    expect(m.hz).toBe(119.9);
  });
  it('classifies values as measured or observed', () => {
    expect(classOfKind('spl')).toBe('measured');
    expect(classOfKind('nits')).toBe('measured');
    expect(classOfKind('colour')).toBe('measured');
    expect(classOfKind('link')).toBe('measured');
    expect(classOfKind('timing')).toBe('measured');
    expect(classOfKind('fov', { method: 'B' })).toBe('measured');
    expect(classOfKind('fov', { method: 'A' })).toBe('observed');
    expect(classOfKind('quick-check')).toBe('observed');
    expect(classOfKind('retention')).toBe('observed');
    expect(classOfKind('note')).toBe('observed');
    expect(classOfKind('mode', { measuredHz: 120 })).toBe('measured');
    expect(classOfKind('mode', {})).toBe('observed');
  });
  it('still loads an old scorecard.json (no new kinds)', () => {
    const old = JSON.stringify([{ deviceKey: 'k', deviceName: 'n', entries: [{ id: '1', at, kind: 'fov', data: { hDeg: 40, vDeg: 22, dDeg: 45, ppd: 38, method: 'A' } }, { id: '2', at, kind: 'bogus', data: {} }] }]);
    const cards = parseCardsText(old);
    expect(cards[0].entries.map((e) => e.kind)).toEqual(['fov']);
  });
});
