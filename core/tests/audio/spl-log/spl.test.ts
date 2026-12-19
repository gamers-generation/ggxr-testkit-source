// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import {
  addReading, allReadings, csvCell, CSV_HEADER, deviceKey, parseNum, parseStore, prefillDevice, readingsToCsv,
  removeReading, signalLabel, validate, type SplForm, type SplReading,
} from './spl';

const form = (o: Partial<SplForm> = {}): SplForm => ({
  device: 'VITURE Luma Ultra', signal: 'pink-20', customSignal: '', weighting: 'A', distanceCm: '10', db: '72.5', notes: '', ...o,
});
const ok = (f: SplForm, d = new Date('2026-11-17T10:00:00Z'), id = 'id1') => {
  const v = validate(f, d, id);
  if (!v.ok) throw new Error(v.errors.join());
  return v.reading;
};

describe('validate', () => {
  it('builds a reading', () => {
    expect(ok(form())).toEqual({
      id: 'id1', ts: '2026-11-17T10:00:00.000Z', device: 'VITURE Luma Ultra', signal: 'Pink noise -20 dBFS',
      weighting: 'A', distanceCm: 10, db: 72.5, notes: '',
    });
  });
  it('accepts a decimal comma and trims', () => {
    const r = ok(form({ db: ' 71,5 ', device: '  X  ', notes: ' hi ' }));
    expect(r.db).toBe(71.5); expect(r.device).toBe('X'); expect(r.notes).toBe('hi');
  });
  it('uses the custom signal text only for custom', () => {
    expect(ok(form({ signal: 'custom', customSignal: ' 1 kHz tone ' })).signal).toBe('1 kHz tone');
    expect(ok(form({ signal: 'sweep', customSignal: 'ignored' })).signal).toBe('Sweep 20 Hz - 20 kHz');
    expect(signalLabel('music', '')).toBe('Music');
  });
  it('rejects bad input with readable errors', () => {
    const bad = validate(form({ device: ' ', signal: 'custom', weighting: 'B', distanceCm: '0', db: 'loud' }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors).toHaveLength(5);
    expect(validate(form({ db: '-3' })).ok).toBe(false);
    expect(validate(form({ db: '250' })).ok).toBe(false);
    expect(validate(form({ distanceCm: '' })).ok).toBe(false);
  });
  it('parseNum is strict', () => {
    expect(parseNum('72')).toBe(72);
    expect(parseNum('.5')).toBe(0.5);
    for (const s of ['', 'abc', '1e3', '12x', 'Infinity', '--1']) expect(parseNum(s)).toBeNull();
  });
  it('prefills the device from the EDID identity', () => {
    expect(prefillDevice({ model: 'Luma Ultra', productCode: 'VIT0120' })).toBe('Luma Ultra');
    expect(prefillDevice({ productCode: 'VIT0120', makerName: 'VITURE' })).toBe('VIT0120');
    expect(prefillDevice({ makerName: 'VITURE' })).toBe('VITURE');
    expect(prefillDevice(undefined)).toBe('');
  });
});

describe('store', () => {
  const r = (id: string, device: string, ts: string): SplReading => ({ ...ok(form({ device }), new Date(ts), id) });
  it('keys by normalised device name and keeps order', () => {
    expect(deviceKey('  VITURE  Luma ')).toBe('viture luma');
    let s = addReading({}, r('1', 'Viture Luma', '2026-11-17T10:00:00Z'));
    s = addReading(s, r('2', 'viture  luma', '2026-11-17T11:00:00Z'));
    s = addReading(s, r('3', 'Other', '2026-11-17T09:00:00Z'));
    expect(Object.keys(s).sort()).toEqual(['other', 'viture luma']);
    expect(s['viture luma']).toHaveLength(2);
    expect(allReadings(s).map((x) => x.id)).toEqual(['2', '1', '3']);
    s = removeReading(s, '3');
    expect(Object.keys(s)).toEqual(['viture luma']);
    s = removeReading(s, '1');
    expect(s['viture luma'].map((x) => x.id)).toEqual(['2']);
  });
  it('round-trips through JSON and survives garbage', () => {
    const s = addReading({}, r('1', 'A', '2026-11-17T10:00:00Z'));
    expect(parseStore(JSON.stringify(s))).toEqual(s);
    for (const g of [null, '', 'not json', '[]', '"x"', '{"a":5}', '{"a":[1,2]}']) expect(parseStore(g)).toEqual({});
  });
});

describe('CSV', () => {
  it('has a header and LF endings', () => {
    expect(readingsToCsv([])).toBe(CSV_HEADER + '\n');
    const csv = readingsToCsv([ok(form())]);
    expect(csv).toBe(`${CSV_HEADER}\n2026-11-17T10:00:00.000Z,VITURE Luma Ultra,Pink noise -20 dBFS,A,10,72.5,\n`);
  });
  it('quotes commas, quotes and newlines', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('l1\nl2')).toBe('"l1\nl2"');
    expect(csvCell('plain')).toBe('plain');
  });
  it('neutralises spreadsheet formula injection', () => {
    for (const evil of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx']) {
      expect(csvCell(evil).replace(/^"/, '').startsWith("'")).toBe(true);
    }
    const csv = readingsToCsv([ok(form({ device: '=HYPERLINK("http://evil","x")', notes: '@SUM(1)' }))]);
    const line = csv.split('\n')[1];
    expect(line).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`);
    expect(line.endsWith(",'@SUM(1)")).toBe(true);
    expect(line).not.toMatch(/(^|,)=/);
  });
});

import { scorePayload as _scorePayload } from './spl';
describe('scorePayload', () => {
  it('maps a reading to the score:spl payload', () => {
    const r = { id: 'x', ts: 't', device: 'D', signal: 'Pink', weighting: 'A' as const, distanceCm: 10, db: 71.5, notes: 'n' };
    expect(_scorePayload(r)).toEqual({ db: 71.5, weighting: 'A', signal: 'Pink', distanceCm: 10, device: 'D', notes: 'n' });
  });
});
