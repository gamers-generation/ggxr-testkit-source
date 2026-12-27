// SPDX-License-Identifier: GPL-3.0-only
// "Press the button marked A": asked once, the first time a controller is seen, to tell an Xbox layout from a Nintendo
// one (many Android handhelds report as Xbox pads but have Nintendo labels). Skippable.
import type { PadInput } from '../runner/padinput';
import { layoutFromA } from '../runner/padconfig';
import { btn, h } from './dom';

export interface LayoutQuestion {
  /** Call after each poll: opens the question when it is due. */
  maybeAsk(): void;
  /** The open dialog, or null. */
  el(): HTMLElement | null;
  skip(): void;
}

export function initLayoutQuestion(pad: PadInput, parent: HTMLElement): LayoutQuestion {
  let modal: HTMLElement | null = null;
  let cancel: (() => void) | null = null;

  const done = (answer: 'xbox' | 'nintendo' | null): void => {
    cancel?.();
    cancel = null;
    modal?.remove();
    modal = null;
    pad.answerLayout(answer);
  };

  return {
    maybeAsk(): void {
      if (modal || !pad.needsLayoutQuestion || pad.isCapturing) return;
      modal = h('div', 'modal pad-ask');
      const card = h('div', 'modal-card narrow');
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-modal', 'true');
      const head = h('div', 'modal-head');
      head.append(h('h2', '', 'Press the button marked A'));
      const body = h('div', 'modal-body');
      const row = h('div', 'row');
      row.append(btn('Skip', () => done(null)));
      body.append(h('p', 'small muted', 'This sets the Xbox or Nintendo layout, so the buttons do what their labels say. Any other button skips. You can change it later under Controller.'), row);
      card.append(head, body);
      modal.append(card);
      parent.append(modal);
      cancel = pad.capture((phys) => { cancel = null; done(layoutFromA(phys)); }, true);
    },
    el: () => modal,
    skip: () => { if (modal) done(null); },
  };
}
