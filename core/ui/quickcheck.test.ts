// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { DisplayIdentity } from '../types';
import {
  ASKED_STEPS, QUICK_STEPS, analyse, applyKey, freshTarget, maxHzAt, promptFor, scoreData, summaryText,
  type QuickDisplay, type QuickInput, type QuickMeasured,
} from './quickcheck';
import { esc, reportHtml, reportJson, reportStem } from './quickreport';

const beast: DisplayIdentity = {
  makerName: 'VITURE', makerCode: 'VIT', model: 'Beast', productCode: 'VIT0120', serialMasked: '***4821',
  reportedSizeCm: { w: 34, h: 19 },
  nativeMode: { width: 3840, height: 2160, hz: 120 },
  modes: [
    { width: 3840, height: 2160, hz: 120 }, { width: 3840, height: 2160, hz: 60 },
    { width: 1920, height: 1080, hz: 120 }, { width: 1920, height: 1080, hz: 60 },
  ],
};
const disp = (over: Partial<QuickDisplay> = {}): QuickDisplay => ({
  name: 'VITURE Beast', pixels: { width: 3840, height: 2160 }, refreshRate: 120, scaleFactor: 1, colorDepth: 24, primary: true, hdr: false, identity: beast, ...over,
});
const good: QuickMeasured = { hz: 119.99, jitterMs: 0.2, missed: 0, seconds: 10 };
const allGood = (): Record<string, boolean | number> => ({ pixels: false, uniformity: true, motion: 5, edges: true, text: 5, banding: false, glare: false });
const input = (over: Partial<QuickInput> = {}): QuickInput => ({ display: disp(), measured: good, answers: allGood(), completed: true, ...over });

describe('steps', () => {
  it('start with the measurement, then ask about the seven things', () => {
    expect(QUICK_STEPS[0].kind).toBe('timing');
    expect(ASKED_STEPS.map((s) => s.id)).toEqual(['pixels', 'uniformity', 'motion', 'edges', 'text', 'banding', 'glare']);
    expect(QUICK_STEPS.find((s) => s.id === 'pixels')!.colors).toHaveLength(5);
  });
  it('maps keys to answers', () => {
    const yn = ASKED_STEPS.find((s) => s.id === 'edges')!;
    const rate = ASKED_STEPS.find((s) => s.id === 'motion')!;
    expect(applyKey(yn, 'Y')).toEqual({ kind: 'answer', value: true });
    expect(applyKey(yn, 'n')).toEqual({ kind: 'answer', value: false });
    expect(applyKey(yn, '3')).toBeNull();
    expect(applyKey(rate, '4')).toEqual({ kind: 'answer', value: 4 });
    expect(applyKey(rate, '6')).toBeNull();
    expect(applyKey(rate, 'y')).toBeNull();
    expect(applyKey(rate, 'skip')).toEqual({ kind: 'skip' });
    expect(applyKey(rate, 'Backspace')).toEqual({ kind: 'back' });
  });
  it('builds prompts', () => {
    expect(promptFor(ASKED_STEPS[0]).options.map((o) => o.key)).toEqual(['y', 'n']);
    expect(promptFor(ASKED_STEPS.find((s) => s.id === 'text')!).options.map((o) => o.key)).toEqual(['1', '2', '3', '4', '5']);
  });
});

describe('mode detection', () => {
  it('flags native 4K120 running at 1080p60 twice (resolution and refresh)', () => {
    const r = analyse(input({ display: disp({ pixels: { width: 1920, height: 1080 }, refreshRate: 60 }) }));
    const ids = r.issues.map((i) => i.id);
    expect(ids).toContain('resolution');
    expect(ids).toContain('refresh');
    expect(r.issues.find((i) => i.id === 'resolution')!.severity).toBe('bad');
    expect(r.issueCount).toBeGreaterThanOrEqual(2);
    expect(r.sentences[0]).toBe('Your display (VITURE Beast) is set to 1920×1080 at 60 Hz.');
    expect(r.sentences[1]).toContain('native mode is 3840×2160 at 120 Hz');
  });
  it('flags only the refresh when the resolution is native', () => {
    const r = analyse(input({ display: disp({ refreshRate: 60 }), measured: { ...good, hz: 59.98 } }));
    expect(r.issues.map((i) => i.id)).toEqual(['refresh']);
    expect(r.sentences[1]).toContain('Switch to 120 Hz in Windows display settings');
  });
  it('uses the best rate at the current resolution from the mode list', () => {
    expect(maxHzAt(beast, 1920, 1080)).toBe(120);
    expect(maxHzAt(beast, 800, 600)).toBeNull();
    const only60: DisplayIdentity = { ...beast, modes: [{ width: 3840, height: 2160, hz: 120 }, { width: 1920, height: 1080, hz: 60 }] };
    const r = analyse(input({ display: disp({ identity: only60, pixels: { width: 1920, height: 1080 }, refreshRate: 60 }), measured: { ...good, hz: 59.98 } }));
    expect(r.issues.map((i) => i.id)).toEqual(['resolution']);
  });
  it('treats 59.94 as 60 and 119.88 as 120', () => {
    const r = analyse(input({ display: disp({ refreshRate: 119.88 }) }));
    expect(r.issues.map((i) => i.id)).not.toContain('refresh');
  });
  it('does not flag an unknown native mode or unknown refresh', () => {
    const r = analyse(input({ display: disp({ identity: undefined, refreshRate: 0 }) }));
    expect(r.issues.filter((i) => i.severity !== 'info')).toHaveLength(0);
    expect(r.sentences[1]).toContain('not known');
  });
});

describe('other measured flags', () => {
  it('flags scaling other than 100%', () => {
    const r = analyse(input({ display: disp({ scaleFactor: 1.5 }) }));
    const s = r.issues.find((i) => i.id === 'scaling')!;
    expect(s.severity).toBe('warn');
    expect(s.title).toContain('150%');
    expect(s.detail).toMatch(/blurry/);
  });
  it('flags a pacing mismatch with the main-display advice', () => {
    const r = analyse(input({ display: disp({ primary: false, refreshRate: 60, pixels: { width: 3840, height: 2160 } }), measured: { hz: 119.99, jitterMs: 0.1, missed: 0, seconds: 10, pacingMismatch: { measuredHz: 119.99, displayHz: 60 } } }));
    const p = r.issues.find((i) => i.id === 'pacing')!;
    expect(p.severity).toBe('bad');
    expect(p.fix).toMatch(/make the glasses the main display/i);
    expect(r.issues.some((i) => i.id === 'not-primary')).toBe(true);
  });
  it('flags missed frames and jitter', () => {
    const r = analyse(input({ measured: { hz: 120, jitterMs: 3, missed: 4, seconds: 10 } }));
    expect(r.issues.map((i) => i.id)).toEqual(expect.arrayContaining(['missed', 'jitter']));
    expect(analyse(input({ measured: { hz: 120, jitterMs: 0.1, missed: 40, seconds: 10 } })).issues.find((i) => i.id === 'missed')!.severity).toBe('bad');
  });
  it('notes HDR on without counting it', () => {
    const r = analyse(input({ display: disp({ hdr: true }) }));
    expect(r.issues.find((i) => i.id === 'hdr')!.severity).toBe('info');
    expect(r.issueCount).toBe(0);
  });
});

describe('answers', () => {
  it('all good gives "No issues found"', () => {
    const r = analyse(input());
    expect(r.issueCount).toBe(0);
    expect(r.headline).toBe('No issues found');
    expect(r.sentences).toContain('No issues found.');
    expect(r.sentences[0]).toContain('VITURE Beast');
    expect(r.sentences[1]).toBe('That is its native mode.');
    expect(summaryText(r)).toContain('Measured 119.99 Hz, 0 missed frames.');
    expect(r.answered).toBe(7);
  });
  it('turns bad answers into issues', () => {
    const a = { ...allGood(), pixels: true, motion: 2, text: 3, banding: true };
    const r = analyse(input({ answers: a }));
    expect(r.issues.find((i) => i.id === 'pixels')!.severity).toBe('bad');
    expect(r.issues.find((i) => i.id === 'motion')!.severity).toBe('bad');
    expect(r.issues.find((i) => i.id === 'text')!.severity).toBe('warn');
    expect(r.issues.find((i) => i.id === 'banding')).toBeTruthy();
    expect(r.issueCount).toBe(4);
    // worst first
    const sev = r.issues.map((i) => i.severity);
    expect(sev).toEqual([...sev].sort((x, y) => ({ bad: 0, warn: 1, info: 2 }[x] - { bad: 0, warn: 1, info: 2 }[y])));
  });
  it('the uniformity question is a problem on "no"', () => {
    expect(analyse(input({ answers: { ...allGood(), uniformity: false } })).issues.map((i) => i.id)).toContain('uniformity');
    expect(analyse(input({ answers: { ...allGood(), edges: false } })).issues.map((i) => i.id)).toContain('edges');
  });
  it('an early end says what was covered', () => {
    const r = analyse(input({ completed: false, answers: { pixels: false, uniformity: undefined } }));
    expect(r.answered).toBe(1);
    expect(r.skipped).toBe(1);
    expect(r.notReached).toBe(5);
    expect(summaryText(r)).toMatch(/ended early \(1 of 7 questions answered, 1 skipped\)/);
  });
  it('the example sentence reads as planned', () => {
    const r = analyse(input({ display: disp({ pixels: { width: 1920, height: 1080 }, refreshRate: 60, identity: { ...beast, nativeMode: { width: 1920, height: 1080, hz: 120 } } }), measured: { hz: 59.98, jitterMs: 0.1, missed: 0, seconds: 10 } }));
    const t = summaryText(r);
    expect(t).toContain('Your display (VITURE Beast) is set to 1920×1080 at 60 Hz. Its native mode is 1920×1080 at 120 Hz. Switch to 120 Hz in Windows display settings. Measured 59.98 Hz, 0 missed frames. Issues found: 1.');
  });
  it('builds a scorecard payload', () => {
    const i = input();
    const d = scoreData(i, analyse(i), { reportPath: 'x.html' });
    expect(d).toMatchObject({ issues: 0, completed: true, measuredHz: 119.99, reportPath: 'x.html' });
  });
});

describe('report', () => {
  const i = input({ display: disp({ pixels: { width: 1920, height: 1080 }, refreshRate: 60, name: 'Beast <b>' }), answers: { ...allGood(), pixels: true } });
  const r = analyse(i);
  it('is self-contained HTML with the masked serial only', () => {
    const html = reportHtml(i, r, { at: '2026-11-21T14:30:00.000Z', appVersion: '0.1.0' });
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<script|<link|url\(/i);
    // The GG badge is the only image and it is a data: URI, so the file stays self-contained.
    expect([...html.matchAll(/src="([^"]*)"/g)].every((m) => m[1].startsWith('data:image/png;base64,'))).toBe(true);
    expect(html).not.toMatch(/<img(?![^>]*src="data:)/i);
    expect(html).toContain('<style>');
    expect(html).toContain('--gg: #283e98');
    expect(html).toContain('Beast &lt;b&gt;');
    expect(html).not.toContain('<b>Beast');
    expect(html).toContain('Not running at the native resolution');
    expect(html).toContain('***4821');
  });
  it('json has the issues and the masked identity', () => {
    const j = reportJson(i, r, { at: '2026-11-21T14:30:00.000Z' }) as { issues: unknown[]; display: { identity: { serialMasked: string } } };
    expect(j.issues.length).toBe(r.issues.length);
    expect(j.display.identity.serialMasked).toBe('***4821');
    expect(JSON.stringify(j)).not.toMatch(/serial"\s*:\s*"[0-9A-F]{8}/);
  });
  it('names the files by date and device', () => {
    expect(reportStem(new Date(2026, 10, 21, 14, 5), 'VITURE: Beast/Pro?')).toBe('2026-11-21 1405 VITURE BeastPro');
    expect(reportStem(new Date(2026, 0, 2, 3, 4), '  ')).toBe('2026-01-02 0304 display');
    expect(esc(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  });
});

describe('freshTarget (identity resolved after the first display list)', () => {
  const plain = { id: 7 };
  const withId = { id: 7, identity: beast };
  it('uses the identities-ready list, so the measured checks see the EDID identity', async () => {
    const api = { listDisplays: async () => [plain], displaysReady: async () => [withId] };
    expect(await freshTarget(api, plain)).toBe(withId);
  });
  it('falls back to the plain list, then to the cached descriptor', async () => {
    expect(await freshTarget({ listDisplays: async () => [withId] }, plain)).toBe(withId);
    expect(await freshTarget({ listDisplays: async () => { throw new Error('x'); }, displaysReady: async () => [] }, plain)).toBe(plain);
  });
  it('without the identity the summary says native mode is unknown, with it the checks run', () => {
    expect(summaryText(analyse(input({ display: disp({ identity: undefined }) })))).toMatch(/native mode is not known/);
    expect(summaryText(analyse(input()))).not.toMatch(/native mode is not known/);
  });
});
