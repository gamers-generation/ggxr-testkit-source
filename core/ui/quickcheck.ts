// SPDX-License-Identifier: GPL-3.0-only
// Guided Quick check (P4): step list, answer handling, issue detection and the plain-words summary. Pure: no DOM,
// no Electron. The panel drives the run (core/ui/quickcheck-ui.ts); the report writer is core/ui/quickreport.ts.
import type { DisplayIdentity } from '../types';

/**
 * Fresh descriptor of the target display. The EDID identity is resolved asynchronously in main, so the panel's first list can
 * lack it: prefer the "identities ready" call (waits up to ~3 s in main), fall back to the plain list, then to `cached`.
 */
export async function freshTarget<D extends { id: number }>(
  api: { listDisplays(): Promise<D[]>; displaysReady?(): Promise<D[]> },
  cached: D,
): Promise<D> {
  for (const get of [api.displaysReady?.bind(api), api.listDisplays.bind(api)]) {
    if (!get) continue;
    try {
      const hit = (await get()).find((x) => x.id === cached.id);
      if (hit) return hit;
    } catch { /* try the next source */ }
  }
  return cached;
}

export type Severity = 'bad' | 'warn' | 'info';

export interface Issue {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  /** What to do about it, when there is something. */
  fix?: string;
}

/** The target display as measured by the OS. */
export interface QuickDisplay {
  name: string;
  /** Current OS mode in physical pixels. */
  pixels: { width: number; height: number };
  /** OS refresh rate (0 = unknown). */
  refreshRate: number;
  scaleFactor: number;
  colorDepth: number;
  primary: boolean;
  /** HDR switched on in Windows (null = not known). */
  hdr: boolean | null;
  identity?: DisplayIdentity;
}

/** Frame-timing result: the last report of the 10 s run. */
export interface QuickMeasured {
  hz: number;
  jitterMs: number;
  missed: number;
  pacingMismatch?: { measuredHz: number; displayHz: number } | null;
  seconds: number;
}

export type StepKind = 'timing' | 'colors' | 'yn' | 'rating';

export interface QuickStep {
  id: string;
  kind: StepKind;
  title: string;
  testId: string;
  view?: string;
  params?: Record<string, unknown>;
  question: string;
  hint?: string;
  /** yn: which answer is the problem. */
  problemWhen?: boolean;
  /** colors: cycle through these, secondsEach each. */
  colors?: string[];
  secondsEach?: number;
  /** timing: how long to measure. */
  seconds?: number;
}

export const QUICK_COLORS = ['#ffffff', '#000000', '#ff0000', '#00ff00', '#0000ff'];

/** About 3 minutes. The first step measures; the rest ask. */
export const QUICK_STEPS: readonly QuickStep[] = [
  { id: 'timing', kind: 'timing', title: 'Frame timing', testId: 'frame-timing', view: 'refresh-meter', seconds: 10, question: 'Measuring the frame rate for 10 seconds. Nothing to do.' },
  {
    id: 'pixels', kind: 'colors', title: 'Dead or stuck pixels', testId: 'pixels', view: 'dead-pixel-hunt', params: { color: '#ffffff', loupe: false },
    colors: QUICK_COLORS, secondsEach: 3, problemWhen: true,
    question: 'Do you see any dead or stuck pixels?', hint: 'Look for dots that stay dark or the wrong colour while the screen cycles white, black, red, green, blue.',
  },
  {
    id: 'uniformity', kind: 'yn', title: 'Uniformity and black level', testId: 'uniformity-black', view: 'near-black-white', params: { view: 'near-black' }, problemWhen: false,
    question: 'Is the picture even, with no blotches or tint, and is black really black?', hint: 'Look at the dark areas and the corners.',
  },
  {
    id: 'motion', kind: 'rating', title: 'Motion blur and ghosting', testId: 'motion-clarity', view: 'pursuit', params: { speed: '960', bg: 'checker', lock: true },
    question: 'Rate motion clarity, 1 to 5.', hint: '1 = heavy blur or double images, 5 = clean and sharp. Follow the moving square with your eyes.',
  },
  {
    id: 'edges', kind: 'yn', title: 'Edge sharpness', testId: 'sharpness-text', view: 'edge-sharpness', problemWhen: false,
    question: 'Are the corners as sharp as the centre?', hint: 'Compare the text and lines in the corners with the middle.',
  },
  {
    id: 'text', kind: 'rating', title: 'Text clarity', testId: 'sharpness-text', view: 'text-clarity', params: { theme: 'light' },
    question: 'Rate text clarity, 1 to 5.', hint: '1 = hard to read, 5 = crisp even at the smallest size.',
  },
  {
    id: 'banding', kind: 'yn', title: 'Banding in gradients', testId: 'colour-check', view: 'gradients', params: { channel: 'grey', mode: 'stepped', direction: 'h' }, problemWhen: true,
    question: 'Do you see bands or steps in the gradient?', hint: 'A smooth display shows a smooth ramp.',
  },
  {
    id: 'glare', kind: 'yn', title: 'Glare and reflections', testId: 'geometry-reflections', view: 'reflections', problemWhen: true,
    question: 'Do you see glare or reflections that get in the way?', hint: 'Look for ghost images or halos around the bright shape.',
  },
];

export const ASKED_STEPS: readonly QuickStep[] = QUICK_STEPS.filter((s) => s.kind !== 'timing');

// ---- answers -------------------------------------------------------------------------------------------------------

/** yn: boolean (true = yes); rating: 1..5; undefined = skipped / not reached. */
export type AnswerValue = boolean | number | undefined;
export type Answers = Record<string, AnswerValue>;

export interface PromptOption { key: string; label: string }
export interface PromptView { question: string; hint?: string; options: PromptOption[]; kind: 'yn' | 'rating' }

export function promptFor(step: QuickStep): PromptView {
  if (step.kind === 'rating') return { question: step.question, ...(step.hint ? { hint: step.hint } : {}), kind: 'rating', options: [1, 2, 3, 4, 5].map((n) => ({ key: String(n), label: String(n) })) };
  return { question: step.question, ...(step.hint ? { hint: step.hint } : {}), kind: 'yn', options: [{ key: 'y', label: 'Yes' }, { key: 'n', label: 'No' }] };
}

export type KeyResult = { kind: 'answer'; value: boolean | number } | { kind: 'skip' } | { kind: 'back' } | null;

/** One key (from the test window, the panel buttons or the phone remote) for the current step. */
export function applyKey(step: QuickStep, key: string): KeyResult {
  const k = key.trim().toLowerCase();
  if (k === 'skip' || k === 's') return { kind: 'skip' };
  if (k === 'back' || k === 'backspace') return { kind: 'back' };
  if (step.kind === 'rating') {
    if (/^[1-5]$/.test(k)) return { kind: 'answer', value: Number(k) };
    return null;
  }
  if (step.kind === 'yn' || step.kind === 'colors') {
    if (k === 'y' || k === 'yes') return { kind: 'answer', value: true };
    if (k === 'n' || k === 'no') return { kind: 'answer', value: false };
  }
  return null;
}

/** Index of the next step to ask after `i` (the timing step is not asked). */
export const nextIndex = (i: number, n: number): number => Math.min(n, i + 1);
export const prevIndex = (i: number): number => Math.max(0, i - 1);

// ---- analysis ------------------------------------------------------------------------------------------------------

export interface QuickInput {
  display: QuickDisplay;
  measured: QuickMeasured | null;
  answers: Answers;
  /** False when the run ended early (Esc): the summary says what was covered. */
  completed: boolean;
}

export interface QuickResult {
  issues: Issue[];
  /** Counted issues: bad + warn (info items are notes). */
  issueCount: number;
  /** "Your display ..." sentences in order. */
  sentences: string[];
  headline: string;
  facts: { label: string; value: string }[];
  /** Steps that were answered / skipped / not reached. */
  answered: number;
  skipped: number;
  notReached: number;
}

export const HZ_TOLERANCE = 0.01;
const sameHz = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(a, b) * HZ_TOLERANCE;
export const fmtHz = (hz: number): string => (Number.isInteger(hz) ? String(hz) : String(Math.round(hz * 100) / 100));
const mode = (w: number, h: number): string => `${w}×${h}`;
const pct = (sf: number): string => `${Math.round(sf * 100)}%`;

/** Highest refresh the display offers at this resolution (from the EDID mode list), or null. */
export function maxHzAt(id: DisplayIdentity | undefined, w: number, h: number): number | null {
  const hz = (id?.modes ?? []).filter((m) => m.width === w && m.height === h).map((m) => m.hz);
  return hz.length ? Math.max(...hz) : null;
}

export const PACING_ADVICE = 'Fix: make the glasses the main display in Windows Settings > Display, or set both displays to the same refresh rate.';

function modeIssues(d: QuickDisplay): { issues: Issue[]; sentences: string[] } {
  const issues: Issue[] = [];
  const { width: w, height: h } = d.pixels;
  const hz = d.refreshRate;
  const cur = `${mode(w, h)}${hz > 0 ? ` at ${fmtHz(hz)} Hz` : ''}`;
  const sentences: string[] = [`Your display (${d.name}) is set to ${cur}.`];
  const nat = d.identity?.nativeMode;
  if (!nat) {
    sentences.push('Its native mode is not known (no readable EDID).');
    return { issues, sentences };
  }
  const natText = `${mode(nat.width, nat.height)} at ${fmtHz(nat.hz)} Hz`;
  const resOk = nat.width === w && nat.height === h;
  if (!resOk) {
    issues.push({
      id: 'resolution', severity: 'bad', title: 'Not running at the native resolution',
      detail: `Set to ${mode(w, h)}; the native mode is ${natText}. Anything but native is scaled and looks soft.`,
      fix: `Switch to ${mode(nat.width, nat.height)} in Windows display settings.`,
    });
  }
  // Best refresh the display offers at the resolution it is running now (native: the EDID native rate, or a higher listed one).
  const best = maxHzAt(d.identity, w, h) ?? nat.hz;
  const target = resOk ? Math.max(best, nat.hz) : best;
  const hzOk = hz <= 0 || sameHz(hz, target) || hz > target;
  if (!hzOk) {
    issues.push({
      id: 'refresh', severity: 'warn', title: 'Not running at the highest refresh rate',
      detail: `Set to ${fmtHz(hz)} Hz; this display offers ${fmtHz(target)} Hz at ${mode(w, h)}.`,
      fix: `Switch to ${fmtHz(target)} Hz in Windows display settings.`,
    });
  }
  if (resOk && hzOk) sentences.push('That is its native mode.');
  else {
    const to = !resOk ? `Switch to ${mode(nat.width, nat.height)} at ${fmtHz(nat.hz)} Hz` : `Switch to ${fmtHz(target)} Hz`;
    sentences.push(`Its native mode is ${natText}. ${to} in Windows display settings.`);
  }
  return { issues, sentences };
}

function levelOfRating(n: number): Severity | null {
  if (n <= 2) return 'bad';
  if (n === 3) return 'warn';
  return null;
}

export function analyse(input: QuickInput): QuickResult {
  const d = input.display;
  const issues: Issue[] = [];
  const facts: { label: string; value: string }[] = [];

  // --- measured automatically -------------------------------------------------------------------------------------
  const m = modeIssues(d);
  issues.push(...m.issues);
  const sentences = [...m.sentences];

  if (d.scaleFactor !== 1) {
    issues.push({
      id: 'scaling', severity: 'warn', title: `Windows scaling is ${pct(d.scaleFactor)}`,
      detail: 'Scaling above or below 100% can make text blurry on the glasses and changes what the tests show.',
      fix: 'Set Scale to 100% for this display in Windows display settings.',
    });
  }
  facts.push({ label: 'Windows scaling', value: pct(d.scaleFactor) });

  facts.push({ label: 'HDR', value: d.hdr === null ? 'not known' : d.hdr ? 'on' : 'off' });
  if (d.hdr === true) {
    issues.push({ id: 'hdr', severity: 'info', title: 'HDR is on in Windows', detail: 'SDR content can look washed out or too dim while HDR is on. Turn it off for SDR tests.' });
  }

  facts.push({ label: 'Colour depth', value: `${d.colorDepth} bit` });
  if (d.colorDepth > 0 && d.colorDepth < 24) {
    issues.push({ id: 'depth', severity: 'warn', title: `Colour depth is ${d.colorDepth} bit`, detail: 'Gradients will show banding at less than 8 bits per colour.', fix: 'Set the colour depth to 8 bit or higher in the graphics driver.' });
  }

  const id = d.identity;
  if (id) {
    const who = [id.makerName ?? id.makerCode, id.model].filter(Boolean).join(' ');
    if (who) facts.push({ label: 'Identity (EDID)', value: `${who}${id.productCode ? ` (${id.productCode})` : ''}` });
    if (id.serialMasked) facts.push({ label: 'Serial', value: id.serialMasked });
    if (id.reportedSizeCm) facts.push({ label: 'Reported size', value: `${id.reportedSizeCm.w} × ${id.reportedSizeCm.h} cm` });
  } else facts.push({ label: 'Identity (EDID)', value: 'not available' });

  facts.push({ label: 'Main display', value: d.primary ? 'yes, the glasses are the main display' : 'no, another display is the main display' });
  if (!d.primary) {
    issues.push({ id: 'not-primary', severity: 'info', title: 'This is not the main display', detail: 'On Windows with several displays, the frame rate can follow the main display. If the measured rate looks wrong, make this display the main one.' });
  }

  // --- frame timing ----------------------------------------------------------------------------------------------
  const ms = input.measured;
  if (ms) {
    facts.push({ label: 'Measured refresh', value: `${ms.hz.toFixed(2)} Hz` });
    facts.push({ label: 'Jitter', value: `${ms.jitterMs.toFixed(2)} ms` });
    facts.push({ label: 'Missed frames', value: String(ms.missed) });
    if (ms.pacingMismatch) {
      issues.push({
        id: 'pacing', severity: 'bad', title: 'Frame pacing follows another display',
        detail: `Measured ${fmtHz(Math.round(ms.pacingMismatch.measuredHz * 10) / 10)} Hz, but this display runs at ${fmtHz(Math.round(ms.pacingMismatch.displayHz * 10) / 10)} Hz. Motion tests will be wrong.`,
        fix: PACING_ADVICE.replace(/^Fix: m/, 'M'),
      });
    } else if (d.refreshRate > 0 && !sameHz(ms.hz, d.refreshRate) && Math.abs(ms.hz - d.refreshRate) / d.refreshRate > 0.02) {
      issues.push({ id: 'hz-differs', severity: 'warn', title: 'Measured rate differs from the OS rate', detail: `Measured ${ms.hz.toFixed(2)} Hz against ${fmtHz(d.refreshRate)} Hz reported by Windows.` });
    }
    if (ms.missed > 0) {
      issues.push({
        id: 'missed', severity: ms.missed > 10 ? 'bad' : 'warn', title: `${ms.missed} missed frame${ms.missed === 1 ? '' : 's'} during the ${ms.seconds} s measurement`,
        detail: 'Dropped frames show up as stutter in motion tests. Close other programs and check the cable and the graphics driver.',
      });
    }
    if (ms.jitterMs > 2) {
      issues.push({ id: 'jitter', severity: 'warn', title: `Frame timing jitter is ${ms.jitterMs.toFixed(1)} ms`, detail: 'The time between frames is uneven, which looks like judder.' });
    }
    sentences.push(`Measured ${ms.hz.toFixed(2)} Hz, ${ms.missed} missed frame${ms.missed === 1 ? '' : 's'}.`);
  } else {
    sentences.push('The frame rate was not measured.');
  }

  // --- asked ---------------------------------------------------------------------------------------------------------
  let answered = 0, skipped = 0, notReached = 0;
  for (const s of ASKED_STEPS) {
    const has = Object.prototype.hasOwnProperty.call(input.answers, s.id);
    const a = input.answers[s.id];
    if (a === undefined) { if (has) skipped++; else notReached++; continue; }
    answered++;
    if (s.kind === 'rating' && typeof a === 'number') {
      facts.push({ label: s.title, value: `${a} of 5` });
      const sev = levelOfRating(a);
      if (sev) issues.push({ id: s.id, severity: sev, title: `${s.title}: rated ${a} of 5`, detail: s.hint ?? '' });
    } else if (typeof a === 'boolean') {
      const problem = a === (s.problemWhen === true);
      facts.push({ label: s.title, value: problem ? 'problem seen' : 'fine' });
      if (problem) issues.push({ id: s.id, severity: s.id === 'pixels' ? 'bad' : 'warn', title: problemTitle(s.id), detail: problemDetail(s.id) });
    }
  }

  const order: Record<Severity, number> = { bad: 0, warn: 1, info: 2 };
  issues.sort((a, b) => order[a.severity] - order[b.severity]);
  const issueCount = issues.filter((i) => i.severity !== 'info').length;
  sentences.push(issueCount === 0 ? 'No issues found.' : `Issues found: ${issueCount}.`);
  if (!input.completed) {
    const covered = `${answered} of ${ASKED_STEPS.length} questions answered`;
    sentences.push(`The check ended early (${covered}${skipped ? `, ${skipped} skipped` : ''}); this summary covers what was done.`);
  } else if (skipped > 0) {
    sentences.push(`${skipped} question${skipped === 1 ? ' was' : 's were'} skipped.`);
  }
  return {
    issues, issueCount, sentences,
    headline: issueCount === 0 ? 'No issues found' : `${issueCount} issue${issueCount === 1 ? '' : 's'} found`,
    facts, answered, skipped, notReached,
  };
}

function problemTitle(id: string): string {
  switch (id) {
    case 'pixels': return 'Dead or stuck pixels seen';
    case 'uniformity': return 'Uneven picture or raised black level';
    case 'edges': return 'Corners are softer than the centre';
    case 'banding': return 'Banding in gradients';
    case 'glare': return 'Glare or reflections';
    default: return 'Problem reported';
  }
}
function problemDetail(id: string): string {
  switch (id) {
    case 'pixels': return 'A dot that stays dark or a wrong colour is a dead or stuck pixel. Note where it is for a warranty claim.';
    case 'uniformity': return 'Blotches, tint or grey blacks point to panel or backlight unevenness, or to the dimming and brightness settings.';
    case 'edges': return 'Soft corners are typical of the optics. Check the fit and the diopter setting first.';
    case 'banding': return 'Visible steps in a smooth ramp mean low bit depth or poor processing.';
    case 'glare': return 'Reflections inside the optics reduce contrast in bright scenes.';
    default: return '';
  }
}

/** One-paragraph version of the sentences (for the modal and the report). */
export const summaryText = (r: QuickResult): string => r.sentences.join(' ');

/** Short numbers for the scorecard entry. */
export function scoreData(input: QuickInput, r: QuickResult, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    issues: r.issueCount,
    bad: r.issues.filter((i) => i.severity === 'bad').length,
    warn: r.issues.filter((i) => i.severity === 'warn').length,
    completed: input.completed,
    osMode: `${input.display.pixels.width}x${input.display.pixels.height}@${input.display.refreshRate}`,
    ...(input.display.identity?.nativeMode ? { nativeMode: `${input.display.identity.nativeMode.width}x${input.display.identity.nativeMode.height}@${input.display.identity.nativeMode.hz}` } : {}),
    ...(input.measured ? { measuredHz: Math.round(input.measured.hz * 100) / 100, missed: input.measured.missed, jitterMs: Math.round(input.measured.jitterMs * 100) / 100 } : {}),
    answers: { ...input.answers },
    summary: summaryText(r),
    ...extra,
  };
}
