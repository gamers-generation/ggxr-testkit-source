// SPDX-License-Identifier: GPL-3.0-only
// "Keep this mode?" overlay of the display mode switch (P4.8 A1), shown in the test window (and in a bare prompt window)
// on the display that was just changed. Large and centred so it reads on glasses. Keys and controller mapping are pure and tested.
import type { ModeAnswer, ModePrompt } from '../../app/shared';
import type { PadAction } from './gamepad';
import { fmtMode } from '../../app/display-modes-logic';

/** Enter keeps; Escape reverts. Every other key is swallowed while the prompt is up (returns null). */
export function modePromptKey(key: string): ModeAnswer | null {
  if (key === 'Enter') return 'keep';
  if (key === 'Escape') return 'revert';
  return null;
}

/** Controller: A keeps, B or Y reverts. While the prompt is up no other pad action reaches the test. */
export function modePromptPad(actions: readonly PadAction[]): ModeAnswer[] {
  const out: ModeAnswer[] = [];
  for (const a of actions) {
    if (a === 'ok') out.push('keep');
    else if (a === 'back' || a === 'y') out.push('revert');
  }
  return out;
}

/** Whole seconds left, rounded up, never below 0. */
export function secondsLeft(deadlineWallMs: number, nowWallMs: number): number {
  return Math.max(0, Math.ceil((deadlineWallMs - nowWallMs) / 1000));
}

export interface PromptText { title: string; now: string; was: string; countdown: string; hint: string }

export function promptText(p: ModePrompt, nowWallMs: number): PromptText {
  const s = secondsLeft(p.deadlineWallMs, nowWallMs);
  return {
    title: 'Keep this mode?',
    now: fmtMode(p.to),
    was: `Was ${fmtMode(p.from)}`,
    countdown: s > 0 ? `Going back in ${s} s` : 'Going back now',
    hint: `Enter, click or controller A keeps it. Esc, controller B or Y goes back.${p.hotkey ? ' Ctrl+Shift+F12 reverts every display.' : ''}`,
  };
}

/** Full-window overlay. `onAnswer` is called with the display id of the prompt being shown. */
export class ModeOverlay {
  private el: HTMLDivElement | null = null;
  private prompt: ModePrompt | null = null;
  private timer: number | undefined;
  private parts: { title: HTMLElement; now: HTMLElement; was: HTMLElement; count: HTMLElement; hint: HTMLElement; label: HTMLElement } | null = null;

  constructor(private parent: HTMLElement, private onAnswer: (displayId: number, a: ModeAnswer) => void) {}

  get active(): boolean { return this.prompt !== null; }

  answer(a: ModeAnswer): void {
    if (this.prompt) this.onAnswer(this.prompt.displayId, a);
  }

  /** Controller: D-pad / stick move between the two buttons, A presses the focused one, B or Y goes back. */
  pad(actions: readonly PadAction[]): void {
    for (const act of actions) {
      const keep = this.el?.querySelector<HTMLButtonElement>('.mp-keep');
      const back = this.el?.querySelector<HTMLButtonElement>('.mp-back');
      if (act === 'left' || act === 'up') keep?.focus();
      else if (act === 'right' || act === 'down') back?.focus();
      else if (act === 'ok' && back && document.activeElement === back) this.answer('revert');
      else for (const m of modePromptPad([act])) this.answer(m);
    }
  }

  show(p: ModePrompt | null): void {
    this.prompt = p;
    if (!p) {
      window.clearInterval(this.timer);
      this.timer = undefined;
      this.el?.remove();
      this.el = null;
      this.parts = null;
      return;
    }
    if (!this.el) this.build();
    this.render();
    if (this.timer === undefined) this.timer = window.setInterval(() => this.render(), 250);
  }

  private build(): void {
    const mk = (cls: string, text = ''): HTMLDivElement => { const d = document.createElement('div'); d.className = cls; d.textContent = text; return d; };
    const el = mk('mp-root');
    el.id = 'mode-prompt';
    el.setAttribute('role', 'alertdialog');
    const card = mk('mp-card');
    const label = mk('mp-label'); const title = mk('mp-title'); const now = mk('mp-now'); const was = mk('mp-was'); const count = mk('mp-count'); const hint = mk('mp-hint');
    const btns = mk('mp-btns');
    const keep = document.createElement('button'); keep.type = 'button'; keep.className = 'mp-keep'; keep.textContent = 'Keep this mode';
    const back = document.createElement('button'); back.type = 'button'; back.className = 'mp-back'; back.textContent = 'Go back';
    keep.addEventListener('click', (e) => { e.stopPropagation(); this.answer('keep'); });
    back.addEventListener('click', (e) => { e.stopPropagation(); this.answer('revert'); });
    btns.append(keep, back);
    card.append(label, title, now, was, count, btns, hint);
    el.append(card);
    // A click anywhere keeps the mode (a remote mouse or a finger on glasses has no precise target); Go back is its own button.
    el.addEventListener('click', () => this.answer('keep'));
    for (const ev of ['pointerdown', 'pointerup', 'pointermove', 'contextmenu'] as const) el.addEventListener(ev, (e) => e.stopPropagation());
    this.parent.append(el);
    this.el = el;
    this.parts = { title, now, was, count, hint, label };
    keep.focus();
  }

  private render(): void {
    const p = this.prompt;
    if (!p || !this.parts) return;
    const t = promptText(p, Date.now());
    this.parts.label.textContent = p.label;
    this.parts.title.textContent = t.title;
    this.parts.now.textContent = t.now;
    this.parts.was.textContent = t.was;
    this.parts.count.textContent = t.countdown;
    this.parts.hint.textContent = t.hint;
  }
}
