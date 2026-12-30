// SPDX-License-Identifier: GPL-3.0-only
// Messages between the phone's control panel (main.ts) and the test output page on an external display (output.ts).
// The native SecondScreen plugin only carries JSON strings: phone -> output with evaluateJavascript, output -> phone with
// a JavaScript interface. Both sides validate everything with parseToOutput / parseFromOutput; nothing else is trusted.
import type { Gesture } from '../../core/types';
import { parseBlock, type SwapBlock } from '../../app/swap-logic';
import type { TestSnapshot } from './swap';
import { validLut, type Lut } from './calibration';

export const GESTURES: readonly Gesture[] = ['swipe-left', 'swipe-right', 'swipe-up', 'swipe-down', 'tap', 'long-press'];

/** What the phone knows about the external display (from DisplayManager), so the output's descriptor is right. */
export interface OutputDisplay { label: string; width: number; height: number; hz: number }

// ---- phone -> output ----
export type ToOutput =
  | { t: 'run'; testId: string; params: Record<string, unknown>; view?: string; display?: OutputDisplay; viewParams?: Record<string, Record<string, unknown>>; resume?: Record<string, unknown>; /** Number of this run; the output's state messages repeat it. */ run?: number }
  /** Swap displays: ask for the running test as it is now. */
  | { t: 'snapshot' }
  | { t: 'stop' }
  | { t: 'params'; params: Record<string, unknown> }
  | { t: 'view'; view: string }
  | { t: 'gesture'; gesture: Gesture }
  /** Controller on the phone: toggle the test HUD / press a key (the alternate-view key) / stick values (-1..1, dead-zoned) for scrub and value adjust. */
  | { t: 'hud' }
  | { t: 'key'; key: string; code: string }
  | { t: 'pad'; lx: number; ly: number; rx: number; ry: number; dtSec: number }
  /** The user answered the photosensitivity warning on the phone: ok = continue, false = cancel. */
  | { t: 'gate'; ok: boolean }
  /** Per-display colour calibration for the output's test stage (calibration.ts); null turns it off. */
  | { t: 'cal'; lut: Lut | null };

// ---- output -> phone ----
export type FromOutput =
  | { t: 'snapshot'; snap: TestSnapshot | null }
  /** What the running test is busy with (Swap displays is blocked then). */
  | { t: 'busy'; block: SwapBlock | null }
  /** The output page is loaded and its test host is ready. Size in device pixels. */
  | { t: 'ready'; w: number; h: number; dpr: number }
  /** run: the number of the last run message, so that a state sent before a new test arrived is not taken for its end. */
  | { t: 'state'; running: boolean; testId: string | null; run?: number }
  | { t: 'log'; event: string; data: unknown; testId: string | null }
  | { t: 'hz'; hz: number }
  /** The test host shows (shown = true) or hides the photosensitivity warning on the external display. */
  | { t: 'gate'; shown: boolean }
  | { t: 'view'; suite: string; view: string }
  /** A controller on the phone changed a value of the running test (right stick): the control panel shows it. */
  | { t: 'param'; key: string; value: number | string | boolean };

const MAX = 65_536;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,120}$/.test(v);
const isStr = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length <= max;

function parse(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.length > MAX) return null;
  try { const j = JSON.parse(raw) as unknown; return isObj(j) && typeof j.t === 'string' ? j : null; } catch { return null; }
}

function parseDisplay(v: unknown): OutputDisplay | null {
  if (!isObj(v) || !isStr(v.label, 120) || !isNum(v.width) || !isNum(v.height) || !isNum(v.hz)) return null;
  if (v.width < 1 || v.height < 1 || v.width > 16384 || v.height > 16384 || v.hz < 0 || v.hz > 1000) return null;
  return { label: v.label, width: Math.round(v.width), height: Math.round(v.height), hz: v.hz };
}

function parseSnapshot(v: unknown): TestSnapshot | null {
  if (!isObj(v) || !isId(v.testId) || !isObj(v.params)) return null;
  if (v.view !== undefined && !isId(v.view)) return null;
  if (v.viewParams !== undefined && !(isObj(v.viewParams) && Object.values(v.viewParams).every(isObj))) return null;
  if (v.resume !== undefined && !isObj(v.resume)) return null;
  return {
    testId: v.testId, params: v.params,
    ...(v.view !== undefined ? { view: v.view as string } : {}),
    ...(v.viewParams !== undefined ? { viewParams: v.viewParams as Record<string, Record<string, unknown>> } : {}),
    ...(v.resume !== undefined ? { resume: v.resume as Record<string, unknown> } : {}),
  };
}

export function parseToOutput(raw: unknown): ToOutput | null {
  const j = parse(raw);
  if (!j) return null;
  switch (j.t) {
    case 'run': {
      if (!isId(j.testId) || !isObj(j.params)) return null;
      if (j.view !== undefined && !isId(j.view)) return null;
      let display: OutputDisplay | undefined;
      if (j.display !== undefined) { const d = parseDisplay(j.display); if (!d) return null; display = d; }
      const s = parseSnapshot(j);
      if (!s) return null;
      if (j.run !== undefined && !isNum(j.run)) return null;
      return { t: 'run', ...s, ...(display ? { display } : {}), ...(j.run !== undefined ? { run: j.run } : {}) };
    }
    case 'snapshot': return { t: 'snapshot' };
    case 'stop': return { t: 'stop' };
    case 'params': return isObj(j.params) ? { t: 'params', params: j.params } : null;
    case 'view': return isId(j.view) ? { t: 'view', view: j.view } : null;
    case 'gesture': return typeof j.gesture === 'string' && (GESTURES as readonly string[]).includes(j.gesture) ? { t: 'gesture', gesture: j.gesture as Gesture } : null;
    case 'gate': return typeof j.ok === 'boolean' ? { t: 'gate', ok: j.ok } : null;
    case 'hud': return { t: 'hud' };
    case 'key': return isStr(j.key, 16) && j.key !== '' && isStr(j.code, 24) ? { t: 'key', key: j.key, code: j.code } : null;
    case 'pad': {
      const v = [j.lx, j.ly, j.rx, j.ry];
      if (!v.every((x) => isNum(x) && Math.abs(x) <= 1) || !isNum(j.dtSec) || j.dtSec < 0 || j.dtSec > 1) return null;
      return { t: 'pad', lx: j.lx as number, ly: j.ly as number, rx: j.rx as number, ry: j.ry as number, dtSec: j.dtSec };
    }
    case 'cal': {
      if (j.lut === null) return { t: 'cal', lut: null };
      const l = validLut(j.lut);
      return l ? { t: 'cal', lut: l } : null;
    }
    default: return null;
  }
}

export function parseFromOutput(raw: unknown): FromOutput | null {
  const j = parse(raw);
  if (!j) return null;
  switch (j.t) {
    case 'snapshot': {
      if (j.snap === null) return { t: 'snapshot', snap: null };
      const snap = parseSnapshot(j.snap);
      return snap ? { t: 'snapshot', snap } : null;
    }
    case 'busy': {
      if (j.block === null) return { t: 'busy', block: null };
      const block = parseBlock(j.block);
      return block ? { t: 'busy', block } : null;
    }
    case 'ready': return isNum(j.w) && isNum(j.h) && isNum(j.dpr) && j.w > 0 && j.h > 0 && j.dpr > 0 ? { t: 'ready', w: j.w, h: j.h, dpr: j.dpr } : null;
    case 'state':
      if (typeof j.running !== 'boolean') return null;
      if (j.testId !== null && !isId(j.testId)) return null;
      if (j.run !== undefined && !isNum(j.run)) return null;
      return { t: 'state', running: j.running, testId: j.testId as string | null, ...(j.run !== undefined ? { run: j.run } : {}) };
    case 'log':
      if (!isStr(j.event, 80) || j.event === '') return null;
      if (j.testId !== null && !isId(j.testId)) return null;
      return { t: 'log', event: j.event, data: j.data, testId: j.testId as string | null };
    case 'hz': return isNum(j.hz) && j.hz >= 0 && j.hz <= 1000 ? { t: 'hz', hz: j.hz } : null;
    case 'gate': return typeof j.shown === 'boolean' ? { t: 'gate', shown: j.shown } : null;
    case 'view': return isId(j.suite) && isId(j.view) ? { t: 'view', suite: j.suite, view: j.view } : null;
    case 'param': {
      const v = j.value;
      const ok = (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean' || isStr(v, 200);
      return isId(j.key) && ok ? { t: 'param', key: j.key, value: v as number | string | boolean } : null;
    }
    default: return null;
  }
}

/** Does this state message end the run the phone is showing? Only when it is about that run: messages cross, and one sent
 *  before the output page received a new test says "nothing is running". */
export const endsRun = (m: Extract<FromOutput, { t: 'state' }>, current: number): boolean => !m.running && m.run === current;

export const encodeMsg = (m: ToOutput | FromOutput): string => JSON.stringify(m);

/** Previous / next view of a suite, wrapping around. null when the suite has fewer than two views or `cur` is unknown. */
export function stepView(views: readonly string[], cur: string | undefined, delta: -1 | 1): string | null {
  if (views.length < 2) return null;
  const i = cur === undefined ? 0 : views.indexOf(cur);
  if (i < 0) return views[0];
  return views[(i + delta + views.length) % views.length];
}
