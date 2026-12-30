// SPDX-License-Identifier: GPL-3.0-only
// Controller screen in the panel: layout (auto / Xbox / Nintendo / PlayStation), press-to-bind remap per action, reset.
// Settings persist through PadInput (localStorage key ggxr.input, shared with the test window).
import type { PadInput } from '../runner/padinput';
import { DEFAULT_BINDINGS, MENU_ROLES, TEST_ROLES, type BindAction } from '../runner/gamepad';
import { bindingName, detectLayout, LAYOUT_LABEL, ROLE_LABEL, type LayoutChoice } from '../runner/padconfig';
import { btn, h } from './dom';
import { glyphKind } from './padhints';

export interface PadSettingsUi { open(): void; close(): void; isOpen(): boolean }

const FIXED: [string, string][] = [
  ['D-pad and left stick', 'Move the focus, or step through a test. Confirm engages a slider or list, left and right change it'],
  ['Right stick', 'Changes the focused value (up and down); left and right move to the next one'],
  ['In the players', 'Either stick: left and right seek 1 s, up and down seek 10 s; hold to repeat. D-pad left and right seek 1 s, up and down change the volume'],
  ['Select + Start', 'Close the test'],
];

/** The controller screen's content (layout, remap rows, reset). Used by the panel's dialog and the Android launcher tab. */
export function createPadSettingsView(pad: PadInput, body: HTMLElement, onClose?: () => void): { render(): void; stop(): void; waiting(): boolean } {
  let cancel: (() => void) | null = null;
  let waiting: BindAction | null = null;

  const stop = (): void => { cancel?.(); cancel = null; waiting = null; };

  function glyphFor(idx: number | null): HTMLElement {
    const name = bindingName(pad.layout, idx);
    const kind = glyphKind(pad.layout, name);
    const g = h('span', `ph-key${kind ? ` g-${kind}` : ''}${name.length > 2 ? ' wide' : ''}`, name);
    return g;
  }

  const controls = (): HTMLElement[] => Array.from(body.querySelectorAll<HTMLElement>('button, select'));

  function render(): void {
    // A re-render replaces the controls: keep controller (D-pad) focus on the same place.
    const focusAt = body.contains(document.activeElement) ? controls().indexOf(document.activeElement as HTMLElement) : -1;
    renderRows();
    if (focusAt >= 0) { const c = controls(); c[Math.min(focusAt, c.length - 1)]?.focus(); }
  }

  function renderRows(): void {
    const s = pad.getSettings();
    body.replaceChildren();
    body.className = `modal-body pad-screen l-${pad.layout}`;
    // status + layout
    const detected = pad.padId ? LAYOUT_LABEL[detectLayout(pad.padId)] : null;
    const status = h('p', 'small muted', pad.connected
      ? `Connected: ${pad.padId || 'controller'}${detected ? `. Detected layout: ${detected}.` : ''}`
      : 'No controller detected. Connect one and press any button; it appears here. Android handhelds show up as a controller too.');
    const layoutSel = h('select');
    for (const k of Object.keys(LAYOUT_LABEL) as LayoutChoice[]) {
      const o = h('option', '', LAYOUT_LABEL[k]);
      o.value = k;
      layoutSel.append(o);
    }
    layoutSel.value = s.layout;
    layoutSel.addEventListener('change', () => { stop(); pad.setLayout(layoutSel.value as LayoutChoice); });
    const layoutRow = h('div', 'pad-row');
    layoutRow.append(h('span', 'pad-name', 'Layout'), layoutSel, h('span', 'muted small', pad.layout === 'nintendo' ? 'Nintendo: A and B, X and Y are swapped by position, so the buttons act as labelled.' : 'Buttons are used by position (south = A on Xbox, Cross on PlayStation, B on Nintendo).'));
    body.append(status, layoutRow);

    const bindRow = (role: BindAction): void => {
      const row = h('div', 'pad-row' + (waiting === role ? ' waiting' : ''));
      const idx = s.bindings[role];
      const changed = idx !== DEFAULT_BINDINGS[role];
      row.append(h('span', 'pad-name', ROLE_LABEL[role]));
      if (waiting === role) {
        row.append(h('span', 'pad-wait', 'Press a button on the controller...'), btn('Cancel', () => { stop(); render(); }));
      } else {
        const cell = h('span', 'pad-cur');
        cell.append(glyphFor(idx));
        if (changed) cell.append(h('span', 'pad-mod', 'changed'));
        row.append(cell, btn('Bind', () => {
          stop();
          waiting = role;
          cancel = pad.capture((i) => { waiting = null; cancel = null; pad.bind(role, i); render(); });
          render();
        }, '', `Press-to-bind: then press a button on the controller`));
      }
      body.append(row);
    };
    body.append(h('h3', 'pad-h', 'In menus'));
    MENU_ROLES.forEach(bindRow);
    body.append(h('h3', 'pad-h', 'In tests'));
    TEST_ROLES.forEach(bindRow);
    body.append(h('h3', 'pad-h', 'Fixed'));
    for (const [k, v] of FIXED) {
      const row = h('div', 'pad-row');
      row.append(h('span', 'pad-name', k), h('span', 'muted small pad-span', v));
      body.append(row);
    }
    const foot = h('div', 'row pad-foot');
    foot.append(btn('Reset to defaults', () => { stop(); pad.reset(); render(); }), ...(onClose ? [btn('Close', () => onClose(), 'primary')] : []));
    body.append(foot);
  }

  pad.onChange(() => { if (body.isConnected && !waiting) render(); });
  return { render, stop, waiting: () => waiting !== null };
}

export function initPadSettings(opts: { pad: PadInput; modal: HTMLElement; body: HTMLElement; openBtn: HTMLElement }): PadSettingsUi {
  const { pad, modal, body } = opts;
  const view = createPadSettingsView(pad, body, () => close());
  function open(): void { modal.hidden = false; view.render(); }
  function close(): void { view.stop(); modal.hidden = true; }

  opts.openBtn.addEventListener('click', open);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  window.addEventListener('keydown', (e) => {
    if (modal.hidden || e.key !== 'Escape') return;
    e.stopPropagation();
    if (view.waiting()) { view.stop(); view.render(); } else close();
  }, true);
  return { open, close, isOpen: () => !modal.hidden };
}
