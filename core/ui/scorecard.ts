// SPDX-License-Identifier: GPL-3.0-only
// Scorecard (P4): pure logic. Device keys, score-event ingestion, summaries, CSV / JSON export and import.
// The main process keeps the store (userData/scorecard.json); the panel edits copies. No DOM, no Electron.
import { testIdOf } from '../tests/aliases';
import type { DeviceScorecard, DisplayIdentity, FovResult, LinkInfo, ModeResult, RetentionResult, ScoreEntry, ScoreKind, ValueClass } from '../types';
import { SCORE_EVENT_PREFIX } from '../types';
import { classOfPower, isPowerData, powerLatest, powerSummary, TOO_SMALL, type PowerLatest } from '../power/data';

export const SCORE_KINDS: readonly ScoreKind[] = ['quick-check', 'fov', 'spl', 'nits', 'colour', 'timing', 'note', 'mode', 'link', 'retention', 'power', 'touch'];

/** Entry kinds as people say them. */
export const KIND_LABEL: Record<ScoreKind, string> = {
  fov: 'FOV', spl: 'SPL', nits: 'Nits', colour: 'Colour', 'quick-check': 'Quick check', note: 'Note', timing: 'Timing',
  mode: 'Mode change', link: 'Link', retention: 'Retention', power: 'Power', touch: 'Touch',
};

/**
 * measured = an instrument or a timing (Hz, frame skips, FOV with method B, SPL, nits, colour dE, link info);
 * observed = judged by eye (quick-check answers, FOV by overlay, retention, notes);
 * estimated = worked out from battery or GPU sensors (power, except a reading typed in from a meter).
 */
export function classOfKind(kind: ScoreKind, data: Record<string, unknown> = {}): ValueClass {
  switch (kind) {
    case 'spl': case 'nits': case 'colour': case 'timing': case 'link': return 'measured';
    case 'fov': return data.method === 'B' ? 'measured' : 'observed';
    case 'mode': return typeof data.measuredHz === 'number' ? 'measured' : 'observed';
    case 'quick-check': case 'retention': case 'note': case 'touch': return 'observed';
    case 'power': return classOfPower(data);
  }
}
export const classOfEntry = (e: ScoreEntry): ValueClass => classOfKind(e.kind, e.data);
export const CLASS_LABEL: Record<ValueClass, string> = { measured: 'measured', observed: 'observed', estimated: 'estimated' };

/** The day tag typed by the user (data.tag), or ''. */
export const tagOf = (e: ScoreEntry): string => (typeof e.data.tag === 'string' ? e.data.tag : '');

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** What the scorecard needs to know about the display a test ran on. */
export interface TargetInfo {
  label: string;
  pixels: { width: number; height: number };
  identity?: DisplayIdentity;
  /** Nicer default device name (maker + model); falls back to the label. */
  name?: string;
}

/** Stable per device: productCode + masked serial when known, else display label + native resolution. */
export function deviceKeyOf(t: TargetInfo): string {
  const id = t.identity;
  if (id?.productCode) return `${id.productCode}|${id.serialMasked ?? ''}`;
  const nat = id?.nativeMode ?? { width: t.pixels.width, height: t.pixels.height };
  return `${t.label} ${nat.width}x${nat.height}`;
}

export function defaultDeviceName(t: TargetInfo): string {
  return t.name || t.identity?.model || t.label;
}

export function newEntryId(now = new Date(), rand = Math.random): string {
  return `${now.toISOString()}-${Math.floor(rand() * 0xffffff).toString(36)}`;
}

export function findCard(cards: readonly DeviceScorecard[], key: string): DeviceScorecard | undefined {
  return cards.find((c) => c.deviceKey === key);
}

/** Returns new cards with the entry filed under the target's device (the card is created when missing). */
export function addEntry(cards: readonly DeviceScorecard[], target: TargetInfo, entry: ScoreEntry): DeviceScorecard[] {
  const key = deviceKeyOf(target);
  const has = cards.some((c) => c.deviceKey === key);
  const base = has ? [...cards] : [...cards, { deviceKey: key, deviceName: defaultDeviceName(target), ...(target.identity ? { identity: target.identity } : {}), entries: [] }];
  return base.map((c) => (c.deviceKey === key ? { ...c, ...(target.identity && !c.identity ? { identity: target.identity } : {}), entries: [...c.entries, entry] } : c));
}

export function deleteEntry(cards: readonly DeviceScorecard[], key: string, entryId: string): DeviceScorecard[] {
  return cards.map((c) => (c.deviceKey === key ? { ...c, entries: c.entries.filter((e) => e.id !== entryId) } : c));
}

/** Legacy fov-overlay result (event 'fov-result') -> FovResult, method A. */
export function legacyFovToResult(data: unknown): FovResult | null {
  if (!isObj(data) || !isObj(data.result)) return null;
  const r = data.result;
  if (!isNum(r.fovH) || !isNum(r.fovV) || !isNum(r.fovD) || !isNum(r.ppd)) return null;
  const eq = isObj(r.equivalent) && isNum(r.equivalent.diagIn) && isNum(r.equivalent.distM) ? { diagIn: r.equivalent.diagIn, atM: r.equivalent.distM } : undefined;
  return {
    method: 'A', hDeg: r.fovH, vDeg: r.fovV, dDeg: r.fovD, ppd: r.ppd,
    screenPx: { w: isNum(r.frameW) ? r.frameW : 0, h: isNum(r.frameH) ? r.frameH : 0 },
    ...(eq ? { equivalentScreen: eq } : {}),
    ...(Array.isArray(data.readings) ? { readings: data.readings.length } : {}),
  };
}

export interface ScoreEvent { event: string; data: unknown; at?: Date }

/** Event -> entry, or null when the event is not a score event. 'spl' (legacy) is handled by ScoreIngestor (dedupe). */
export function entryFromEvent(ev: ScoreEvent, testId?: string): ScoreEntry | null {
  const at = ev.at ?? new Date();
  const mk = (kind: ScoreKind, data: Record<string, unknown>): ScoreEntry => ({ id: newEntryId(at), at: at.toISOString(), kind, ...(testId ? { testId } : {}), data });
  if (ev.event.startsWith(SCORE_EVENT_PREFIX)) {
    const k = ev.event.slice(SCORE_EVENT_PREFIX.length);
    const kind = (SCORE_KINDS as readonly string[]).includes(k) ? (k as ScoreKind) : 'note';
    if (kind === 'power') return null; // tests never measure power; only the Estimated power section files it
    const data: Record<string, unknown> = isObj(ev.data) ? { ...ev.data } : { value: ev.data };
    if (kind === 'note' && !(SCORE_KINDS as readonly string[]).includes(k)) data.event = ev.event;
    return mk(kind, data);
  }
  if (ev.event === 'fov-result') {
    const r = legacyFovToResult(ev.data);
    return r ? mk('fov', { ...r }) : null;
  }
  if (ev.event === 'spl') return mk('spl', isObj(ev.data) ? { ...ev.data } : {});
  return null;
}

export interface IngestDeps {
  /** Called for each entry to file. */
  file(entry: ScoreEntry): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  /** How long a legacy 'spl' waits for its accompanying 'score:spl'. */
  splWaitMs?: number;
}

/**
 * Feeds log events of one test window into the scorecard. Legacy 'spl' is held back briefly: when a 'score:spl' follows
 * (spl-log emits both for one reading) only the score entry is filed, so a reading never lands twice.
 */
export class ScoreIngestor {
  private pending: { entry: ScoreEntry; timer: unknown }[] = [];
  constructor(private readonly d: IngestDeps) {}

  push(ev: ScoreEvent, testId?: string): void {
    const entry = entryFromEvent(ev, testId);
    if (!entry) return;
    if (ev.event === 'spl') {
      const p = { entry, timer: undefined as unknown };
      p.timer = this.d.setTimeout(() => this.release(p, true), this.d.splWaitMs ?? 400);
      this.pending.push(p);
      return;
    }
    if (ev.event === `${SCORE_EVENT_PREFIX}spl`) {
      // Drop the oldest waiting legacy reading (the one this score event accompanies).
      const p = this.pending.shift();
      if (p) this.d.clearTimeout(p.timer);
    }
    this.d.file(entry);
  }

  private release(p: { entry: ScoreEntry; timer: unknown }, file: boolean): void {
    const i = this.pending.indexOf(p);
    if (i < 0) return;
    this.pending.splice(i, 1);
    if (file) this.d.file(p.entry);
  }

  /** Flush waiting legacy readings now (window closing). */
  flush(): void {
    for (const p of [...this.pending]) { this.d.clearTimeout(p.timer); this.release(p, true); }
  }
}

// ---- parsing / validation ------------------------------------------------------------------------------------------

export function parseEntry(v: unknown): ScoreEntry | null {
  if (!isObj(v) || typeof v.id !== 'string' || typeof v.at !== 'string' || !(SCORE_KINDS as readonly string[]).includes(String(v.kind)) || !isObj(v.data)) return null;
  if (v.kind === 'power' && !isPowerData(v.data)) return null;
  return { id: v.id, at: v.at, kind: v.kind as ScoreKind, ...(typeof v.testId === 'string' ? { testId: testIdOf(v.testId) } : {}), data: v.data };
}

function parseClaimed(v: unknown): DeviceScorecard['claimed'] | undefined {
  if (!isObj(v)) return undefined;
  const out: NonNullable<DeviceScorecard['claimed']> = {};
  for (const k of ['fovDeg', 'nits', 'ppd', 'hz'] as const) if (isNum(v[k])) out[k] = v[k] as number;
  if (typeof v.notes === 'string') out.notes = v.notes.slice(0, 2000);
  return out;
}

export function parseCards(v: unknown): DeviceScorecard[] {
  const list = Array.isArray(v) ? v : isObj(v) && Array.isArray(v.devices) ? v.devices : [];
  const out: DeviceScorecard[] = [];
  const seen = new Set<string>();
  for (const c of list) {
    if (!isObj(c) || typeof c.deviceKey !== 'string' || !c.deviceKey || seen.has(c.deviceKey)) continue;
    seen.add(c.deviceKey);
    const entries = Array.isArray(c.entries) ? c.entries.map(parseEntry).filter((e): e is ScoreEntry => !!e) : [];
    const claimed = parseClaimed(c.claimed);
    out.push({
      deviceKey: c.deviceKey,
      deviceName: typeof c.deviceName === 'string' && c.deviceName ? c.deviceName.slice(0, 120) : c.deviceKey,
      ...(isObj(c.identity) ? { identity: c.identity as DisplayIdentity } : {}),
      ...(claimed ? { claimed } : {}),
      entries,
    });
  }
  return out;
}

export function parseCardsText(text: string): DeviceScorecard[] {
  try { return parseCards(JSON.parse(text)); } catch { return []; }
}

export const cardsToJson = (cards: readonly DeviceScorecard[]): string => JSON.stringify(cards, null, 2);

/** Merge imported cards into the existing ones: new devices are added, entries are added when their id is new. */
export function mergeCards(base: readonly DeviceScorecard[], incoming: readonly DeviceScorecard[]): DeviceScorecard[] {
  const out = base.map((c) => ({ ...c, entries: [...c.entries] }));
  for (const inc of incoming) {
    const mine = out.find((c) => c.deviceKey === inc.deviceKey);
    if (!mine) { out.push({ ...inc, entries: [...inc.entries] }); continue; }
    const ids = new Set(mine.entries.map((e) => e.id));
    for (const e of inc.entries) if (!ids.has(e.id)) mine.entries.push(e);
    if (!mine.claimed && inc.claimed) mine.claimed = inc.claimed;
    if (!mine.identity && inc.identity) mine.identity = inc.identity;
  }
  return out;
}

// ---- latest measured values ----------------------------------------------------------------------------------------

export function latest(card: DeviceScorecard, kind: ScoreKind): ScoreEntry | undefined {
  let best: ScoreEntry | undefined;
  for (const e of card.entries) if (e.kind === kind && (!best || e.at >= best.at)) best = e;
  return best;
}

export interface Measured {
  fov?: FovResult;
  fovAt?: string;
  splReadings: { db: number; weighting: string; signal: string; distanceCm?: number }[];
  quickIssues?: number;
  quickAt?: string;
  hz?: number;
  nitsPeak?: number;
  nitsFull?: number;
  deAvg?: number;
  deMax?: number;
  gamutPct?: number;
  gamutSpace?: string;
  /** Frames missed during the quick check's timing run (measured). */
  missed?: number;
  link?: LinkInfo;
  mode?: ModeResult;
  retention?: RetentionResult;
  /** Latest of each Touchscreen view. */
  touch?: { coveragePct?: number; maxTouches?: number };
  /** Estimated power and meter readings (only present while that section is turned on). */
  power?: PowerLatest;
}

const numOf = (v: unknown): number | undefined => (isNum(v) ? v : undefined);

export function measuredOf(card: DeviceScorecard): Measured {
  const m: Measured = { splReadings: [] };
  const fov = latest(card, 'fov');
  if (fov && isNum(fov.data.hDeg) && isNum(fov.data.vDeg) && isNum(fov.data.dDeg)) { m.fov = fov.data as unknown as FovResult; m.fovAt = fov.at; }
  const spl = card.entries.filter((e) => e.kind === 'spl' && isNum(e.data.db)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 3);
  m.splReadings = spl.map((e) => ({ db: e.data.db as number, weighting: String(e.data.weighting ?? ''), signal: String(e.data.signal ?? ''), ...(isNum(e.data.distanceCm) ? { distanceCm: e.data.distanceCm } : {}) }));
  const q = latest(card, 'quick-check');
  if (q) { m.quickIssues = numOf(q.data.issues); m.quickAt = q.at; m.hz = numOf(q.data.measuredHz); }
  if (m.hz === undefined) { const t = latest(card, 'timing'); if (t) m.hz = numOf(t.data.hz); }
  if (q) m.missed = numOf(q.data.missed);
  const lk = latest(card, 'link');
  if (lk && isNum(lk.data.width) && isNum(lk.data.height) && isNum(lk.data.hz)) m.link = lk.data as unknown as LinkInfo;
  const md = latest(card, 'mode');
  if (md && isObj(md.data.from) && isObj(md.data.to)) m.mode = md.data as unknown as ModeResult;
  const rt = latest(card, 'retention');
  if (rt && isNum(rt.data.burnSec) && Array.isArray(rt.data.matches)) m.retention = rt.data as unknown as RetentionResult;
  const byTime = card.entries.filter((e) => e.kind === 'touch').sort((a, b) => a.at.localeCompare(b.at));
  for (const e of byTime) {
    if (isNum(e.data.coveragePct)) (m.touch ??= {}).coveragePct = e.data.coveragePct;
    if (isNum(e.data.maxTouches)) (m.touch ??= {}).maxTouches = e.data.maxTouches;
  }
  const n = latest(card, 'nits');
  if (n) { m.nitsPeak = numOf(n.data.peak); m.nitsFull = numOf(n.data.fullField); }
  const c = latest(card, 'colour');
  if (c) { m.deAvg = numOf(c.data.deAvg); m.deMax = numOf(c.data.deMax); m.gamutPct = numOf(c.data.gamutPct); if (typeof c.data.gamutSpace === 'string') m.gamutSpace = c.data.gamutSpace; }
  const pw = powerLatest(card);
  if (pw) m.power = pw;
  return m;
}

/** One-line description of an entry for lists. */
export function entrySummary(e: ScoreEntry): string {
  const d = e.data;
  const f1 = (n: unknown): string => (isNum(n) ? (Math.round(n * 10) / 10).toString() : '?');
  switch (e.kind) {
    case 'fov': return `FOV ${f1(d.hDeg)}° × ${f1(d.vDeg)}° (D ${f1(d.dDeg)}°), ${f1(d.ppd)} PPD, method ${String(d.method ?? '?')}`;
    case 'spl': return `${f1(d.db)} dB${String(d.weighting ?? '')}${d.signal ? `, ${String(d.signal)}` : ''}${isNum(d.distanceCm) ? `, ${d.distanceCm} cm` : ''}`;
    case 'quick-check': return `Quick check: ${isNum(d.issues) ? d.issues : '?'} issue${d.issues === 1 ? '' : 's'}${isNum(d.measuredHz) ? `, ${f1(d.measuredHz)} Hz` : ''}`;
    case 'nits': return `Brightness: peak ${f1(d.peak)} nits, full-field ${f1(d.fullField)} nits`;
    case 'colour': return `Colour: ΔE avg ${f1(d.deAvg)} / max ${f1(d.deMax)}, gamut ${f1(d.gamutPct)}% ${String(d.gamutSpace ?? '')}`.trim();
    case 'timing': return `Timing: ${f1(d.hz)} Hz`;
    case 'mode': {
      const f = isObj(d.from) ? d.from : {}; const t = isObj(d.to) ? d.to : {};
      const md = (o: Record<string, unknown>): string => `${isNum(o.w) ? o.w : '?'}×${isNum(o.h) ? o.h : '?'} @ ${f1(o.hz)} Hz`;
      return `Mode ${md(f)} to ${md(t)}, ${d.kept ? 'kept' : 'reverted'}${isNum(d.measuredHz) ? `, measured ${f1(d.measuredHz)} Hz` : ''}`;
    }
    case 'link': return `Link: ${String(d.output ?? '?')} ${isNum(d.width) ? d.width : '?'}×${isNum(d.height) ? d.height : '?'} @ ${f1(d.hz)} Hz, ${isNum(d.bitsPerColor) ? d.bitsPerColor : '?'} bit${d.hdr ? ', HDR' : ', SDR'}${isNum(d.sdrWhiteNits) ? `, SDR white ${f1(d.sdrWhiteNits)} nits` : ''}${d.colorEncoding ? `, ${String(d.colorEncoding)}` : ''}`;
    case 'retention': {
      const mt = Array.isArray(d.matches) ? d.matches.length : 0;
      return `Retention: burn ${isNum(d.burnSec) ? d.burnSec : '?'} s, ${mt} match${mt === 1 ? '' : 'es'}, ${isNum(d.ghostGoneSec) ? `gone after ${f1(d.ghostGoneSec)} s` : 'not gone'}`;
    }
    case 'touch': return isNum(d.coveragePct) ? `Touch: ${f1(d.coveragePct)}% of the screen reached` : `Touch: most touches at once ${f1(d.maxTouches)}`;
    case 'power': return isPowerData(d) ? powerSummary(d) : 'Power';
    case 'note': return String(d.text ?? d.value ?? 'Note').slice(0, 120);
  }
}

// ---- CSV -----------------------------------------------------------------------------------------------------------

/** RFC 4180 quoting; text that a spreadsheet would run as a formula gets a leading apostrophe. */
export function csvCell(v: unknown): string {
  if (v === undefined || v === null) return '';
  let s = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvRow = (cells: readonly unknown[]): string => cells.map(csvCell).join(',');

const r1 = (n: number | undefined): number | undefined => (n === undefined ? undefined : Math.round(n * 100) / 100);

export const DEVICE_COLUMNS = [
  'device', 'key', 'maker', 'model', 'product code', 'serial (masked)', 'native mode',
  'claimed FOV (°)', 'measured H FOV (°)', 'measured V FOV (°)', 'measured D FOV (°)', 'FOV method',
  'claimed PPD', 'measured PPD',
  'claimed nits', 'measured peak nits', 'measured full-field nits',
  'claimed Hz', 'measured Hz',
  'SPL (dB)', 'SPL weighting', 'ΔE avg', 'ΔE max', 'gamut %', 'gamut space',
  'quick-check issues', 'quick-check date', 'claimed notes',
] as const;

/** Added to the device columns only while the Estimated power section is turned on. */
export const POWER_COLUMNS = [
  'estimated device power (W)', 'device power ± (W)', 'estimated GPU power (W)', 'GPU power ± (W)', 'GPU',
  'estimated added draw (W)', 'added draw ± (W)', 'measured with a meter (W)',
] as const;

/** One row per device: claimed values next to the measured ones. */
export function devicesCsv(cards: readonly DeviceScorecard[], withPower = false): string {
  const lines = [csvRow([...DEVICE_COLUMNS, ...(withPower ? POWER_COLUMNS : [])])];
  for (const c of cards) {
    const m = measuredOf(c);
    const id = c.identity;
    const nat = id?.nativeMode ? `${id.nativeMode.width}x${id.nativeMode.height}@${r1(id.nativeMode.hz)}` : '';
    const spl = m.splReadings[0];
    const p = m.power;
    lines.push(csvRow([
      c.deviceName, c.deviceKey, id?.makerName ?? id?.makerCode, id?.model, id?.productCode, id?.serialMasked, nat,
      c.claimed?.fovDeg, r1(m.fov?.hDeg), r1(m.fov?.vDeg), r1(m.fov?.dDeg), m.fov?.method,
      c.claimed?.ppd, r1(m.fov?.ppd),
      c.claimed?.nits, m.nitsPeak, m.nitsFull,
      c.claimed?.hz, r1(m.hz),
      spl?.db, spl?.weighting, m.deAvg, m.deMax, m.gamutPct, m.gamutSpace,
      m.quickIssues, m.quickAt?.slice(0, 10), c.claimed?.notes,
      ...(withPower ? [
        r1(p?.battery?.watts), r1(p?.battery?.plusMinus), r1(p?.gpu?.watts), r1(p?.gpu?.plusMinus), p?.gpu?.gpu,
        p?.addedDraw ? p.addedDraw.watts === undefined ? TOO_SMALL : r1(p.addedDraw.watts) : undefined, r1(p?.addedDraw?.plusMinus), p?.meter?.watts,
      ] : []),
    ]));
  }
  return lines.join('\r\n') + '\r\n';
}

/** Long format: one row per entry. */
export function entriesCsv(cards: readonly DeviceScorecard[]): string {
  const lines = [csvRow(['device', 'key', 'time', 'kind', 'test', 'summary', 'data (JSON)'])];
  for (const c of cards) {
    for (const e of [...c.entries].sort((a, b) => a.at.localeCompare(b.at))) {
      lines.push(csvRow([c.deviceName, c.deviceKey, e.at, e.kind, e.testId, entrySummary(e), JSON.stringify(e.data)]));
    }
  }
  return lines.join('\r\n') + '\r\n';
}

/** Minimal CSV reader (for tests and sanity checks): handles quotes, escaped quotes and newlines inside cells. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = ''; rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
