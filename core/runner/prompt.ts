// SPDX-License-Identifier: GPL-3.0-only
// Quick check prompt in the test window: which key / pad button means which answer. Pure and unit-tested.
import type { QuickPrompt } from '../../app/shared';
import type { PadAction } from './gamepad';

export interface PromptPadResult {
  /** Answer keys to send ('y', 'n', '1'..'5', 'skip', 'back'). */
  answers: string[];
  /** New highlighted option index (rating prompts). */
  sel: number;
  /** Actions the prompt did not use (LB / RB still switch views, Start, ...). */
  rest: PadAction[];
}

export const RATING_COUNT = 5;

/** Keyboard: the key to send for this prompt, or null when the key is not a prompt key. */
export function promptKey(p: QuickPrompt, key: string, sel: number): string | null {
  const k = key.length === 1 ? key.toLowerCase() : key;
  if (k === 's') return 'skip';
  if (k === 'Backspace') return p.canBack ? 'back' : null;
  if (p.kind === 'yn') return k === 'y' ? 'y' : k === 'n' ? 'n' : null;
  if (p.kind === 'rating') {
    if (/^[1-5]$/.test(k)) return k;
    if (k === 'Enter' && sel >= 0) return String(sel + 1);
  }
  return null;
}

/** Controller: A = yes / pick, B = no, X = skip, Y = back one question. In a rating, the D-pad moves 1..5 and B does
 *  nothing. Y on the first question does nothing (it must not close the check by accident). */
export function promptPad(p: QuickPrompt, actions: readonly PadAction[], sel: number): PromptPadResult {
  const answers: string[] = [];
  const rest: PadAction[] = [];
  let cur = sel;
  for (const a of actions) {
    if (p.kind === 'rating') {
      if (a === 'left' || a === 'down') { cur = cur < 0 ? 2 : Math.max(0, cur - 1); continue; }
      if (a === 'right' || a === 'up') { cur = cur < 0 ? 2 : Math.min(RATING_COUNT - 1, cur + 1); continue; }
      if (a === 'a') { if (cur >= 0) answers.push(String(cur + 1)); continue; }
      if (a === 'b') continue;
    } else if (p.kind === 'yn') {
      if (a === 'a') { answers.push('y'); continue; }
      if (a === 'b') { answers.push('n'); continue; }
    }
    if (a === 'x') { answers.push('skip'); continue; }
    if (a === 'y') { if (p.canBack) answers.push('back'); continue; }
    rest.push(a);
  }
  return { answers, sel: cur, rest };
}
