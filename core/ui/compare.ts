// SPDX-License-Identifier: GPL-3.0-only
// Compare (P4): "device + day" against "device + day". Pure logic (no DOM), so it can be tested and reused by the graphic.
import type { DeviceScorecard, ScoreEntry, ValueClass } from '../types';
import { btn, h, select } from './dom';
import { daysOf, dayOf } from './history';
import { CLASS_LABEL, classOfKind, measuredOf, type Measured } from './scorecard';
import { POWER_LABEL, TOO_SMALL, powerList, powerNotes, wattsText, type PowerData } from '../power/data';

export { dayOf };

/** One side of a comparison: a device, optionally limited to one day (local date YYYY-MM-DD; '' = every run). */
export interface Subject {
  key: string;
  name: string;
  day: string;
  entries: ScoreEntry[];
  /** Tag typed for that day, when there is one. */
  tag?: string;
}

export function subjectOf(card: DeviceScorecard, day = ''): Subject {
  const entries = day ? card.entries.filter((e) => dayOf(e.at) === day) : [...card.entries];
  const tags = entries.map((e) => (typeof e.data.tag === 'string' ? e.data.tag : '')).filter(Boolean);
  return { key: card.deviceKey, name: card.deviceName, day, entries, ...(tags.length ? { tag: tags[tags.length - 1] } : {}) };
}

export function subjectLabel(s: Subject): string {
  return `${s.name}${s.day ? `, ${s.day}` : ''}${s.tag ? ` (${s.tag})` : ''}`;
}

export type Verdict = 'better' | 'worse' | 'same' | '';

export interface CompareRow {
  id: string;
  label: string;
  cls: ValueClass;
  /** Display text per side; '-' when missing. */
  aText: string;
  bText: string;
  /** Signed difference (B minus A) as text; '-' when it cannot be formed. */
  diffText: string;
  /** From the point of view of B: better / worse / same than A. Empty when no direction is clear. */
  verdict: Verdict;
  hasA: boolean;
  hasB: boolean;
}

export const DASH = '-';

interface Spec {
  id: string;
  label: string;
  unit: string;
  digits: number;
  /** 'higher' / 'lower' is better; undefined = no clear direction. */
  better?: 'higher' | 'lower';
  /** Numeric value; Infinity means "never" (e.g. a ghost that did not go). */
  value(m: Measured): number | undefined;
  /** Text override for non-numeric values (e.g. a resolution). */
  text?(m: Measured): string | undefined;
  /** Uncertainty of the value; a difference inside the combined uncertainty is shown as too small to measure. */
  err?(m: Measured): number | undefined;
  /** False when the two values must not be subtracted (measured under different conditions). */
  comparable?(a: Measured, b: Measured): boolean;
  /** Class of the value on one side. */
  cls(m: Measured, s: Subject): ValueClass;
}

const fovClass = (s: Subject): ValueClass => {
  let best: ScoreEntry | undefined;
  for (const e of s.entries) if (e.kind === 'fov' && (!best || e.at >= best.at)) best = e;
  return classOfKind('fov', best?.data ?? {});
};

const SPECS: readonly Spec[] = [
  { id: 'hz', label: 'Refresh', unit: 'Hz', digits: 2, better: 'higher', value: (m) => m.hz, cls: () => 'measured' },
  { id: 'missed', label: 'Frame skips', unit: '', digits: 0, better: 'lower', value: (m) => m.missed, cls: () => 'measured' },
  { id: 'fovH', label: 'FOV horizontal', unit: '°', digits: 1, better: 'higher', value: (m) => m.fov?.hDeg, cls: (_m, s) => fovClass(s) },
  { id: 'fovV', label: 'FOV vertical', unit: '°', digits: 1, better: 'higher', value: (m) => m.fov?.vDeg, cls: (_m, s) => fovClass(s) },
  { id: 'fovD', label: 'FOV diagonal', unit: '°', digits: 1, better: 'higher', value: (m) => m.fov?.dDeg, cls: (_m, s) => fovClass(s) },
  { id: 'ppd', label: 'Pixels per degree', unit: 'PPD', digits: 1, better: 'higher', value: (m) => m.fov?.ppd, cls: (_m, s) => fovClass(s) },
  { id: 'nitsPeak', label: 'Brightness, peak', unit: 'nits', digits: 0, better: 'higher', value: (m) => m.nitsPeak, cls: () => 'measured' },
  { id: 'nitsFull', label: 'Brightness, full-field', unit: 'nits', digits: 0, better: 'higher', value: (m) => m.nitsFull, cls: () => 'measured' },
  { id: 'deAvg', label: 'Colour error, average', unit: 'ΔE', digits: 2, better: 'lower', value: (m) => m.deAvg, cls: () => 'measured' },
  { id: 'deMax', label: 'Colour error, max', unit: 'ΔE', digits: 2, better: 'lower', value: (m) => m.deMax, cls: () => 'measured' },
  { id: 'gamut', label: 'Gamut coverage', unit: '%', digits: 0, better: 'higher', value: (m) => m.gamutPct, cls: () => 'measured' },
  { id: 'spl', label: 'Sound level', unit: 'dB', digits: 1, value: (m) => m.splReadings[0]?.db, cls: () => 'measured' },
  { id: 'linkMode', label: 'Link mode', unit: '', digits: 0, value: () => undefined, text: (m) => (m.link ? `${m.link.width}×${m.link.height} @ ${fmt(m.link.hz, 2)} Hz` : undefined), cls: () => 'measured' },
  { id: 'bits', label: 'Bits per colour', unit: 'bit', digits: 0, better: 'higher', value: (m) => m.link?.bitsPerColor, cls: () => 'measured' },
  { id: 'hdr', label: 'HDR', unit: '', digits: 0, value: () => undefined, text: (m) => (m.link ? (m.link.hdr ? 'on' : 'off') : undefined), cls: () => 'measured' },
  { id: 'sdrWhite', label: 'SDR white level', unit: 'nits', digits: 0, value: (m) => m.link?.sdrWhiteNits, cls: () => 'measured' },
  { id: 'issues', label: 'Quick check issues', unit: '', digits: 0, better: 'lower', value: (m) => m.quickIssues, cls: () => 'observed' },
  {
    id: 'ghost', label: 'Retention, ghost gone after', unit: 's', digits: 0, better: 'lower',
    value: (m) => (m.retention ? (m.retention.ghostGoneSec === null ? Infinity : m.retention.ghostGoneSec) : undefined),
    text: (m) => (m.retention && m.retention.ghostGoneSec === null ? 'not gone' : undefined),
    cls: () => 'observed',
  },
  // Power: no better / worse, since it depends on the device, its brightness and what it was doing. The meter reading has
  // its own row and is never mixed with the estimates.
  { id: 'powerBattery', label: POWER_LABEL.battery, unit: 'W', digits: 1, value: (m) => m.power?.battery?.watts, err: (m) => m.power?.battery?.plusMinus, cls: () => 'estimated' },
  { id: 'powerGpu', label: POWER_LABEL.gpu, unit: 'W', digits: 1, value: (m) => m.power?.gpu?.watts, err: (m) => m.power?.gpu?.plusMinus, cls: () => 'estimated' },
  {
    id: 'powerAdded', label: POWER_LABEL['added-draw'], unit: 'W', digits: 1, value: (m) => m.power?.addedDraw?.watts, err: (m) => m.power?.addedDraw?.plusMinus,
    text: (m) => (m.power?.addedDraw && m.power.addedDraw.watts === undefined ? TOO_SMALL : undefined),
    comparable: (a, b) => a.power?.addedDraw?.platform === b.power?.addedDraw?.platform && a.power?.addedDraw?.pattern === b.power?.addedDraw?.pattern,
    cls: () => 'estimated',
  },
  { id: 'powerMeter', label: POWER_LABEL.meter, unit: 'W', digits: 1, value: (m) => m.power?.meter?.watts, cls: () => 'measured' },
];

function fmt(n: number, digits: number): string {
  return n.toFixed(digits);
}

const withUnit = (n: number, s: Spec): string => `${fmt(n, s.digits)}${s.unit ? (s.unit === '°' || s.unit === '%' ? s.unit : ` ${s.unit}`) : ''}`;

function sideOf(spec: Spec, subj: Subject | undefined, m: Measured | undefined): { n?: number; text: string; has: boolean } {
  if (!subj || !m) return { text: DASH, has: false };
  const n = spec.value(m);
  const t = spec.text?.(m);
  if (t !== undefined) return { ...(n !== undefined ? { n } : {}), text: t, has: true };
  if (n === undefined) return { text: DASH, has: false };
  const err = spec.err?.(m);
  return { n, text: err === undefined ? withUnit(n, spec) : wattsText(n, err), has: true };
}

/** Rows for A against B. Rows where neither side has a value are left out. B may be undefined (single summary). */
export function compareSubjects(a: Subject, b?: Subject): CompareRow[] {
  const ma = measuredOf({ deviceKey: a.key, deviceName: a.name, entries: a.entries });
  const mb = b ? measuredOf({ deviceKey: b.key, deviceName: b.name, entries: b.entries }) : undefined;
  const rows: CompareRow[] = [];
  for (const spec of SPECS) {
    const sa = sideOf(spec, a, ma);
    const sb = sideOf(spec, b, mb);
    if (!sa.has && !sb.has) continue;
    let diffText = DASH;
    let verdict: Verdict = '';
    const na = sa.n;
    const nb = sb.n;
    const ea = ma ? spec.err?.(ma) : undefined;
    const eb = mb ? spec.err?.(mb) : undefined;
    if (ma && mb && spec.comparable && !spec.comparable(ma, mb)) { /* different conditions: no difference */ }
    else if (na !== undefined && nb !== undefined && ea !== undefined && eb !== undefined) {
      const pm = Math.hypot(ea, eb);
      const delta = nb - na;
      diffText = Math.abs(delta) <= pm ? TOO_SMALL : `${delta > 0 ? '+' : '−'}${wattsText(Math.abs(delta), pm)}`;
    } else if (na !== undefined && nb !== undefined) {
      const bothFinite = Number.isFinite(na) && Number.isFinite(nb);
      const pow = 10 ** spec.digits;
      const ra = bothFinite ? Math.round(na * pow) / pow : na;
      const rb = bothFinite ? Math.round(nb * pow) / pow : nb;
      const delta = rb - ra;
      if (ra === rb) { diffText = spec.digits ? `0.${'0'.repeat(spec.digits)}` : '0'; if (spec.better) verdict = 'same'; }
      else {
        if (bothFinite) diffText = `${delta > 0 ? '+' : '−'}${fmt(Math.abs(delta), spec.digits)}${spec.unit === '°' || spec.unit === '%' ? spec.unit : spec.unit ? ` ${spec.unit}` : ''}`;
        if (spec.better) verdict = (delta > 0) === (spec.better === 'higher') ? 'better' : 'worse';
      }
    }
    const classes: ValueClass[] = [];
    if (sa.has && ma) classes.push(spec.cls(ma, a));
    if (sb.has && mb && b) classes.push(spec.cls(mb, b));
    rows.push({ id: spec.id, label: spec.label, cls: classes.includes('estimated') ? 'estimated' : classes.every((c) => c === 'measured') ? 'measured' : 'observed', aText: sa.text, bText: sb.text, diffText, verdict, hasA: sa.has, hasB: sb.has });
  }
  return rows;
}

/** The sentences that go with the power values of these subjects ([] when there are none). */
export function powerNotesOf(...subjects: (Subject | undefined)[]): string[] {
  const all: PowerData[] = subjects.flatMap((s) => (s ? powerList(measuredOf({ deviceKey: s.key, deviceName: s.name, entries: s.entries }).power) : []));
  return powerNotes(all);
}

/** Plain words for the verdict column. */
export const VERDICT_LABEL: Record<Verdict, string> = { better: 'better', worse: 'worse', same: 'same', '': '' };

// ---- UI ------------------------------------------------------------------------------------------------------------

export interface CompareDeps {
  cards(): DeviceScorecard[];
  /** Called with the current pair when the user presses Export graphic. */
  exportGraphic(a: Subject, b: Subject): void;
}

export interface CompareState { aKey: string; aDay: string; bKey: string; bDay: string }

/** "Device + day" choices for one select: every run, then each day with entries. */
function dayOptions(card: DeviceScorecard | undefined): { value: string; label: string }[] {
  const out = [{ value: '', label: 'All runs' }];
  if (card) for (const d of daysOf(card.entries)) out.push({ value: d.day, label: `${d.day}${d.tag ? `, ${d.tag}` : ''}` });
  return out;
}

export function renderCompare(d: CompareDeps, st: CompareState, onChange: () => void): HTMLElement {
  const cards = d.cards();
  const wrap = h('div', 'sec cmp');
  wrap.append(h('h2', 'sub-h', 'Compare'));
  if (cards.length === 0) { wrap.append(h('div', 'muted small', 'No devices with results yet')); return wrap; }
  if (!cards.some((c) => c.deviceKey === st.aKey)) st.aKey = cards[0].deviceKey;
  if (!cards.some((c) => c.deviceKey === st.bKey)) st.bKey = (cards[1] ?? cards[0]).deviceKey;
  const cardOf = (k: string): DeviceScorecard | undefined => cards.find((c) => c.deviceKey === k);
  const picker = (title: string, keyOf: 'aKey' | 'bKey', dayKey: 'aDay' | 'bDay'): HTMLElement => {
    const box = h('div', 'cmp-pick');
    box.append(h('span', 'sc-l', title));
    const dev = select(cards.map((c) => ({ value: c.deviceKey, label: c.deviceName })), st[keyOf], (v) => { st[keyOf] = v; st[dayKey] = ''; onChange(); });
    dev.className = 'pl-select';
    const day = select(dayOptions(cardOf(st[keyOf])), st[dayKey], (v) => { st[dayKey] = v; onChange(); });
    day.className = 'pl-select';
    box.append(dev, day);
    return box;
  };
  const pick = h('div', 'cmp-picks');
  pick.append(picker('A', 'aKey', 'aDay'), picker('B', 'bKey', 'bDay'));
  wrap.append(pick);
  const ca = cardOf(st.aKey);
  const cb = cardOf(st.bKey);
  if (!ca || !cb) return wrap;
  const sa = subjectOf(ca, st.aDay);
  const sb = subjectOf(cb, st.bDay);
  const rows = compareSubjects(sa, sb);
  const table = h('div', 'cmp-table');
  const head = h('div', 'cmp-row cmp-hd');
  head.append(h('span', 'sc-l', ''), h('span', 'cmp-n', 'A'), h('span', 'cmp-n', 'B'), h('span', 'cmp-n', 'Difference'), h('span', 'cmp-v', 'B is'));
  table.append(head);
  for (const r of rows) {
    const row = h('div', 'cmp-row');
    const lab = h('span', 'sc-l', r.label);
    lab.append(h('span', `val-class ${r.cls}`, CLASS_LABEL[r.cls]));
    row.append(lab, h('span', 'cmp-n mono', r.aText), h('span', 'cmp-n mono', r.bText), h('span', 'cmp-n mono', r.diffText), h('span', `cmp-v ${r.verdict}`, VERDICT_LABEL[r.verdict]));
    table.append(row);
  }
  if (rows.length === 0) table.append(h('div', 'muted small', 'Nothing to compare yet for this pair'));
  wrap.append(table);
  for (const n of powerNotesOf(sa, sb)) wrap.append(h('div', 'muted small', n));
  wrap.append(btn('Export graphic', () => d.exportGraphic(sa, sb), '', 'Save A against B as a transparent PNG for the video editor'));
  return wrap;
}
