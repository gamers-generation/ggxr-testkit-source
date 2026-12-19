// SPDX-License-Identifier: GPL-3.0-only
import { Frame, gray, type RGB3 } from '../_shared/frame';

/** Swatch light-square offsets above the grey, keys 1..6. */
export const DELTAS = [1, 2, 3, 4, 6, 8] as const;
export const MAX_CHECK_SEC = 600;
export const BURN_MINUTES = [1, 2, 5, 10] as const;
export const MAX_GREY = 255 - DELTAS[DELTAS.length - 1];

export type Phase = 'burn' | 'check' | 'done';
export interface Match { atSec: number; step: number; deltaCode: number }
export interface RetentionState {
  phase: Phase;
  burnSecTarget: number;
  blockPxParam: number;     // 0 = auto
  greyCode: number;
  phaseStartMs: number;
  burnSec: number;          // actual seconds the pattern was shown (set when leaving burn)
  blockPx: number;          // device px actually drawn (updated by the module)
  matches: Match[];
  ghostGoneSec: number | null;
}
export interface RetentionScore {
  burnSec: number; blockPx: number; greyCode: number;
  matches: Match[]; ghostGoneSec: number | null; method: 'observed';
}

export const autoBlock = (w: number, h: number): number => Math.max(1, Math.floor(Math.min(w, h) / 8));
export const blockFor = (w: number, h: number, param: number): number => (param > 0 ? Math.floor(param) : autoBlock(w, h));
export const swatchCell = (h: number): number => Math.max(2, Math.floor(h / 54));
const round1 = (n: number): number => Math.round(n * 10) / 10;

export function normParams(p: Record<string, unknown>): { burnSecTarget: number; blockPxParam: number; greyCode: number; startPhase: 'burn' | 'check' } {
  const m = Number(p.burnMin);
  const burnMin = (BURN_MINUTES as readonly number[]).includes(m) ? m : 2;
  const b = Number(p.blockPx);
  const g = Number(p.greyCode);
  return {
    burnSecTarget: burnMin * 60,
    blockPxParam: Number.isFinite(b) && b > 0 ? Math.min(2000, Math.floor(b)) : 0,
    greyCode: Number.isFinite(g) ? Math.max(0, Math.min(MAX_GREY, Math.round(g))) : 128,
    startPhase: p.startPhase === 'check' ? 'check' : 'burn',
  };
}

export function initialState(p: Record<string, unknown>, nowMs: number): RetentionState {
  const n = normParams(p);
  return {
    phase: n.startPhase, burnSecTarget: n.burnSecTarget, blockPxParam: n.blockPxParam, greyCode: n.greyCode,
    phaseStartMs: nowMs, burnSec: 0, blockPx: 0, matches: [], ghostGoneSec: null,
  };
}

export const elapsedSec = (s: RetentionState, nowMs: number): number => Math.max(0, (nowMs - s.phaseStartMs) / 1000);

export function score(s: RetentionState): RetentionScore {
  return { burnSec: s.burnSec, blockPx: s.blockPx, greyCode: s.greyCode, matches: s.matches.map((m) => ({ ...m })), ghostGoneSec: s.ghostGoneSec, method: 'observed' };
}

/** Transition result: new state plus whether the score event should be emitted now. */
export interface Step { s: RetentionState; emit: boolean }

export function nextPhase(s: RetentionState, nowMs: number): Step {
  if (s.phase === 'burn') return { s: { ...s, phase: 'check', burnSec: round1(elapsedSec(s, nowMs)), phaseStartMs: nowMs }, emit: false };
  if (s.phase === 'check') return { s: { ...s, phase: 'done' }, emit: true };
  return { s: restart(s, nowMs), emit: false };
}
export function restart(s: RetentionState, nowMs: number): RetentionState {
  return { ...s, phase: 'burn', phaseStartMs: nowMs, burnSec: 0, matches: [], ghostGoneSec: null };
}
/** Time-driven transitions: burn ends on its own, check ends after 10 minutes. */
export function tick(s: RetentionState, nowMs: number): Step {
  const e = elapsedSec(s, nowMs);
  if (s.phase === 'burn' && e >= s.burnSecTarget) return nextPhase(s, nowMs);
  if (s.phase === 'check' && e >= MAX_CHECK_SEC) return { s: { ...s, phase: 'done' }, emit: true };
  return { s, emit: false };
}
export function pressStep(s: RetentionState, step: number, nowMs: number): RetentionState {
  if (s.phase !== 'check' || step < 1 || step > DELTAS.length) return s;
  return { ...s, matches: [...s.matches, { atSec: round1(elapsedSec(s, nowMs)), step, deltaCode: DELTAS[step - 1] }] };
}
export function ghostGone(s: RetentionState, nowMs: number): Step {
  if (s.phase !== 'check') return { s, emit: false };
  return { s: { ...s, phase: 'done', ghostGoneSec: round1(elapsedSec(s, nowMs)) }, emit: true };
}

const mmss = (sec: number): string => {
  const t = Math.floor(sec);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

export function hudText(s: RetentionState, nowMs: number): string {
  const e = elapsedSec(s, nowMs);
  if (s.phase === 'burn') return `BURN  ${mmss(Math.max(0, s.burnSecTarget - e))} left of ${mmss(s.burnSecTarget)}  block ${s.blockPx}px  Space/tap = skip to check`;
  if (s.phase === 'check') {
    const keys = DELTAS.map((d, i) => `${i + 1}=+${d}`).join(' ');
    const last = s.matches.at(-1);
    return `CHECK  ${mmss(e)}  grey ${s.greyCode}  swatches ${keys}  G = ghost gone  R = restart` +
      (last ? `  last: ${last.step} (+${last.deltaCode}) at ${last.atSec}s` : '');
  }
  const m = s.matches.map((x) => `${x.step}@${x.atSec}s`).join(' ') || 'none';
  return `DONE  matches ${m}  ghost gone ${s.ghostGoneSec === null ? 'not seen' : `${s.ghostGoneSec}s`}  (observed, by eye)  R = restart`;
}

/** Light square code for swatch index i (0..5). */
export const swatchLight = (grey: number, i: number): number => Math.min(255, grey + DELTAS[i]);

/** Swatch rectangles in device px: 2x2 checker per swatch, bottom-left corner. */
export function swatchLayout(w: number, h: number): { x: number; y: number; cell: number; size: number }[] {
  const cell = swatchCell(h);
  const size = cell * 2, gap = cell;
  const x0 = cell * 2, y = h - cell * 2 - size;
  return DELTAS.map((_, i) => ({ x: x0 + i * (size + gap), y, cell, size }));
}

export function render(w: number, h: number, s: RetentionState): Uint8ClampedArray {
  const f = new Frame(w, h);
  if (s.phase === 'burn') {
    const b = blockFor(w, h, s.blockPxParam);
    const white: RGB3 = [255, 255, 255];
    for (let by = 0; by * b < h; by++) {
      for (let bx = 0; bx * b < w; bx++) {
        if (((bx + by) & 1) === 0) f.rect(bx * b, by * b, b, b, white);
      }
    }
    return f.data;
  }
  const g = gray(s.greyCode);
  f.fill(g);
  if (s.phase === 'check') {
    swatchLayout(w, h).forEach((r, i) => {
      const light = gray(swatchLight(s.greyCode, i));
      f.rect(r.x, r.y, r.cell, r.cell, light);
      f.rect(r.x + r.cell, r.y + r.cell, r.cell, r.cell, light);
    });
  }
  return f.data;
}
