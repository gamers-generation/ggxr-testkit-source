// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { LocalScorecard, STORE_KEY } from './scores';

class Mem { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } }
const target = () => ({ label: 'This device', pixels: { width: 2400, height: 1080 }, name: 'Phone' });

describe('LocalScorecard', () => {
  it('files score events under the device and survives a reload', () => {
    const kv = new Mem();
    const s = new LocalScorecard(kv, target);
    s.push('mounted', { id: 'x' }, 'refresh-meter');
    s.push('score:timing', { hz: 119.9 }, 'refresh-meter');
    s.push('score:mode', { from: { w: 2400, h: 1080, hz: 60 }, to: { w: 2400, h: 1080, hz: 120 }, kept: true }, undefined);
    expect(s.all()).toHaveLength(1);
    expect(s.all()[0].entries.map((e) => e.kind)).toEqual(['timing', 'mode']);
    expect(kv.getItem(STORE_KEY)).toContain('119.9');
    const again = new LocalScorecard(kv, target);
    expect(again.all()[0].entries).toHaveLength(2);
    expect(again.toCsv('entries')).toContain('timing');
  });

  it('starts empty on corrupt storage', () => {
    const kv = new Mem();
    kv.setItem(STORE_KEY, '{nope');
    expect(new LocalScorecard(kv, target).all()).toEqual([]);
  });
});
