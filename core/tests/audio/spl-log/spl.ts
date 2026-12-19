// SPDX-License-Identifier: GPL-3.0-only
// Pure logic for the SPL log: validation, storage shape, CSV (formula-injection safe).

export type Weighting = 'A' | 'C' | 'Z';
export const WEIGHTINGS: Weighting[] = ['A', 'C', 'Z'];
export const SIGNAL_CHOICES = [
  { value: 'pink-20', label: 'Pink noise -20 dBFS' },
  { value: 'sweep', label: 'Sweep 20 Hz - 20 kHz' },
  { value: 'music', label: 'Music' },
  { value: 'custom', label: 'Custom' },
] as const;
export const STORAGE_KEY = 'ggxr.spl-log.v1';

export interface SplReading {
  id: string;
  ts: string;               // ISO time
  device: string;
  signal: string;           // label text (custom text for 'custom')
  weighting: Weighting;
  distanceCm: number;
  db: number;
  notes: string;
}

export interface SplForm {
  device: string; signal: string; customSignal: string; weighting: string;
  distanceCm: string; db: string; notes: string;
}

export type Store = Record<string, SplReading[]>;

export const deviceKey = (name: string): string => name.trim().toLowerCase().replace(/\s+/g, ' ');

/** Default device name from the EDID identity (model, else product code, else maker). */
export function prefillDevice(id?: { model?: string; productCode?: string; makerName?: string }): string {
  return (id?.model || id?.productCode || id?.makerName || '').trim();
}

export function signalLabel(value: string, custom: string): string {
  if (value === 'custom') return custom.trim();
  return SIGNAL_CHOICES.find((s) => s.value === value)?.label ?? value;
}

export function validate(form: SplForm, now = new Date(), id = ''): { ok: true; reading: SplReading } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const device = form.device.trim();
  if (!device) errors.push('Device name is required');
  const signal = signalLabel(form.signal, form.customSignal);
  if (!signal) errors.push('Signal is required (type a custom signal name)');
  if (!WEIGHTINGS.includes(form.weighting as Weighting)) errors.push('Weighting must be A, C or Z');
  const dist = parseNum(form.distanceCm);
  if (dist === null || dist <= 0 || dist > 10000) errors.push('Distance must be a number of cm greater than 0');
  const db = parseNum(form.db);
  if (db === null || db < 0 || db > 200) errors.push('Reading must be a number of dB between 0 and 200');
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    reading: {
      id: id || `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ts: now.toISOString(), device, signal, weighting: form.weighting as Weighting,
      distanceCm: dist!, db: db!, notes: form.notes.trim(),
    },
  };
}

/** Strict number parse: accepts a decimal comma, rejects '', 'abc', '1e3x', Infinity. */
export function parseNum(s: string): number | null {
  const t = s.trim().replace(',', '.');
  if (!/^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function addReading(store: Store, r: SplReading): Store {
  const k = deviceKey(r.device);
  return { ...store, [k]: [...(store[k] ?? []), r] };
}

export function removeReading(store: Store, id: string): Store {
  const out: Store = {};
  for (const [k, list] of Object.entries(store)) {
    const rest = list.filter((r) => r.id !== id);
    if (rest.length) out[k] = rest;
  }
  return out;
}

/** All readings, newest first. */
export function allReadings(store: Store): SplReading[] {
  return Object.values(store).flat().sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
}

export function parseStore(raw: string | null): Store {
  if (!raw) return {};
  try {
    const o = JSON.parse(raw) as unknown;
    if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
    const out: Store = {};
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue;
      const list = v.filter((r): r is SplReading => !!r && typeof r === 'object' &&
        typeof (r as SplReading).id === 'string' && typeof (r as SplReading).device === 'string' &&
        typeof (r as SplReading).db === 'number');
      if (list.length) out[k] = list;
    }
    return out;
  } catch { return {}; }
}

// ----------------------------------------------------------------------- CSV
/** Neutralise spreadsheet formula injection (leading = + - @ tab CR), then RFC 4180 quote. */
export function csvCell(s: string): string {
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_HEADER = 'timestamp,device,signal,weighting,distance_cm,reading_db,notes';

/** CSV of readings in the order given: LF line endings, trailing LF. Numbers are written from validated numeric fields. */
export function readingsToCsv(readings: SplReading[]): string {
  const rows = [CSV_HEADER];
  for (const r of readings) {
    rows.push([
      csvCell(r.ts), csvCell(r.device), csvCell(r.signal), r.weighting,
      String(r.distanceCm), String(r.db), csvCell(r.notes),
    ].join(','));
  }
  return rows.join('\n') + '\n';
}

/** Payload of the scorecard event 'score:spl' for one saved reading (pure). */
export function scorePayload(r: SplReading): { db: number; weighting: Weighting; signal: string; distanceCm: number; device: string; notes: string } {
  return { db: r.db, weighting: r.weighting, signal: r.signal, distanceCm: r.distanceCm, device: r.device, notes: r.notes };
}
