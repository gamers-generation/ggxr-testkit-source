// SPDX-License-Identifier: GPL-3.0-only
// QA playlist run (no peers): `electron . --ggxr-qa=<json>` runs the Shootout preset (or the Quick check) through the real panel, runner, main
// process and test host with offscreen windows (nothing takes over a display), and writes every step start with its
// reveal time, the slate timing and the slate frame trace to a JSON file. Driven by `npm run shot -- --qa-playlist`.
import fs from 'node:fs';
import path from 'node:path';
import { parsePackSteps, type PackQaStep } from './qa-packs';

export interface QaOptions {
  /** 'playlist': run the Shootout preset. 'quick': run the guided Quick check with scripted answers. */
  mode: 'playlist' | 'quick' | 'packs';
  /** Seconds per step (replaces the preset durations). */
  stepSec: number;
  /** Slate countdown seconds (the preset uses 3). */
  countdownSec: number;
  width: number;
  height: number;
  out: string;
  timeoutMs: number;
  /** packs mode: which pack to drive and the ordered steps. */
  pack: 'public' | 'local';
  steps: PackQaStep[];
}

export function parseQaArg(argv: readonly string[]): QaOptions | null {
  const arg = argv.find((a) => a.startsWith('--ggxr-qa='));
  if (!arg) return null;
  const o = JSON.parse(arg.slice('--ggxr-qa='.length)) as Record<string, unknown>;
  const num = (v: unknown, d: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  return {
    mode: o.mode === 'quick' ? 'quick' : o.mode === 'packs' ? 'packs' : 'playlist',
    stepSec: num(o.stepSec, 2, 1, 120),
    countdownSec: num(o.countdownSec, 1, 0, 10),
    width: Math.round(num(o.width, 1280, 320, 3840)),
    height: Math.round(num(o.height, 720, 240, 2160)),
    out: String(o.out ?? 'qa-shots/playlist/run.json'),
    timeoutMs: num(o.timeoutMs, o.mode === 'packs' ? 900_000 : 240_000, 10_000, 3_600_000),
    pack: o.pack === 'local' || o.pack === 'private' ? 'local' : 'public', // 'private' is the old spelling
    steps: parsePackSteps(o.steps),
  };
}

export interface QaRecord { t: number; from: 'panel' | 'test'; event: string; data: unknown }

/** Collects events and writes the result file when the panel reports the run finished. */
export class QaRecorder {
  readonly records: QaRecord[] = [];
  private readonly t0 = Date.now();
  /** Extra fields from the main process (packs mode: install dir, discovery result). */
  extra: Record<string, unknown> = {};
  constructor(private readonly opts: QaOptions) {}

  add(from: 'panel' | 'test', event: string, data: unknown): void {
    if (event === 'resize') return;
    this.records.push({ t: Date.now() - this.t0, from, event, data });
  }

  /** Summary used by the caller and by the file: steps with reveal times, slate flash frame counts. */
  summary(): Record<string, unknown> {
    const packs = this.records.find((r) => r.event === 'qa-packs-done')?.data;
    if (packs && typeof packs === 'object') return { options: this.opts, ...(packs as Record<string, unknown>), ...this.extra };
    const quick = this.records.find((r) => r.event === 'quick-done')?.data;
    const steps = this.records.filter((r) => r.event === 'qa-step').map((r) => r.data);
    const traces = this.records.filter((r) => r.event === 'slate-trace').map((r) => r.data);
    return { options: this.opts, ...(quick ? { quick } : {}), steps, slateTraces: traces, slateFlashFrames: traces.map((t) => (t as { whiteFrames?: number }).whiteFrames) };
  }

  write(): string {
    const file = path.resolve(this.opts.out);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...this.summary(), events: this.records }, null, 2));
    return file;
  }
}
