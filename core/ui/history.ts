// SPDX-License-Identifier: GPL-3.0-only
// Device history (P4): the runs of one device grouped by day, newest first, with an optional tag per day
// ("firmware 2.1", "via ROG Ally") stored on the entries' data.tag. Logic is pure; renderHistory builds the DOM.
import type { DeviceScorecard, ScoreEntry } from '../types';
import { btn, h, textInput } from './dom';
import { icon } from './icons';
import { CLASS_LABEL, KIND_LABEL, classOfEntry, entrySummary, tagOf } from './scorecard';

/** Local calendar day (YYYY-MM-DD) of an ISO time. */
export function dayOf(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at.slice(0, 10);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Local HH:MM of an ISO time. */
export function timeOf(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at.slice(11, 16);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

export interface DayGroup {
  day: string;
  /** The day's tag: the one on the newest tagged entry, '' when none. */
  tag: string;
  /** Newest first. */
  entries: ScoreEntry[];
}

/** Entries grouped by local day, newest day first, newest entry first within a day. */
export function daysOf(entries: readonly ScoreEntry[]): DayGroup[] {
  const map = new Map<string, ScoreEntry[]>();
  for (const e of [...entries].sort((a, b) => b.at.localeCompare(a.at))) {
    const k = dayOf(e.at);
    const l = map.get(k);
    if (l) l.push(e); else map.set(k, [e]);
  }
  return [...map.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([day, list]) => ({ day, tag: list.map(tagOf).find(Boolean) ?? '', entries: list }));
}

/** Returns new cards with `tag` set on every entry of that device and day ('' removes the tag). */
export function setDayTag(cards: readonly DeviceScorecard[], deviceKey: string, day: string, tag: string): DeviceScorecard[] {
  const t = tag.trim().slice(0, 80);
  return cards.map((c) => {
    if (c.deviceKey !== deviceKey) return c;
    return {
      ...c,
      entries: c.entries.map((e) => {
        if (dayOf(e.at) !== day) return e;
        const { tag: _old, ...rest } = e.data;
        return { ...e, data: t ? { ...rest, tag: t } : rest };
      }),
    };
  });
}

export interface HistoryDeps {
  card: DeviceScorecard;
  /** The user typed a tag for a day (called on every change; the caller debounces the save). */
  onTag(day: string, tag: string): void;
  onDelete(entryId: string): void;
  /** Called when the user wants this day exported as a graphic. */
  onExportDay?(day: string): void;
}

export function renderHistory(d: HistoryDeps): HTMLElement {
  const wrap = h('div', 'sec hist');
  const groups = daysOf(d.card.entries);
  wrap.append(h('h2', 'sub-h', `History ${groups.length} day${groups.length === 1 ? '' : 's'}`));
  if (groups.length === 0) { wrap.append(h('div', 'muted small', 'No runs for this device yet')); return wrap; }
  for (const g of groups) {
    const sec = h('div', 'hist-day');
    const head = h('div', 'hist-head');
    head.append(h('span', 'hist-date mono', g.day), h('span', 'muted small', `${g.entries.length} run${g.entries.length === 1 ? '' : 's'}`));
    const tag = textInput(g.tag, (v) => d.onTag(g.day, v), { placeholder: 'Tag, e.g. firmware 2.1', size: 28, maxLength: 80 });
    tag.className = 'hist-tag';
    tag.setAttribute('aria-label', `Tag for ${g.day}`);
    head.append(tag);
    if (d.onExportDay) head.append(btn('Export graphic', () => d.onExportDay?.(g.day), 'mini', 'Save this day as a transparent PNG'));
    sec.append(head);
    for (const e of g.entries) {
      const row = h('div', 'sc-entry');
      row.append(
        h('span', 'sc-when mono', timeOf(e.at)),
        h('span', `sc-kind k-${e.kind}`, KIND_LABEL[e.kind] ?? e.kind),
        h('span', 'sc-sum', entrySummary(e)),
        h('span', `val-class ${classOfEntry(e)}`, CLASS_LABEL[classOfEntry(e)]),
      );
      const del = btn('', () => d.onDelete(e.id), 'mini', 'Delete this entry');
      del.setAttribute('aria-label', 'Delete this entry');
      del.append(icon('x'));
      row.append(del);
      sec.append(row);
    }
    wrap.append(sec);
  }
  return wrap;
}
