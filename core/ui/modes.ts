// SPDX-License-Identifier: GPL-3.0-only
// Panel side of the display mode switch (P4.8 A1) and the link info: "Display mode" section, "Keep this mode?" dialog,
// scorecard entries. The countdown itself runs in main; this file only shows it and sends the answer.
import type { DisplayMode, GgxrApi, LinkReading, MeasuredHz, ModeListResult, ModeOutcome, ModePrompt } from '../../app/shared';
import type { ModeResult } from '../types';
import { fmtMode, groupModes, sameMode } from '../../app/display-modes-logic';
import { linkEntryData, linkLine } from '../../app/display-link-format';
import { modePromptKey, modePromptPad, promptText } from '../runner/modeprompt';
import type { PadAction } from '../runner/gamepad';
import { h, btn } from './dom';
import { newEntryId } from './scorecard';

export const MODE_NOTE = 'Switches to a mode this display already lists. Not saved: a restart or Revert puts the old mode back.';

// ---- pure helpers (unit-tested) ---------------------------------------------------------------------------------------------

export interface ModeOption { value: string; label: string; mode: DisplayMode; current: boolean }
export interface ModeOptionGroup { label: string; options: ModeOption[] }

export const modeValue = (m: Pick<DisplayMode, 'w' | 'h' | 'hz'>): string => `${m.w}x${m.h}x${m.hz}`;

/** Dropdown content: modes grouped by resolution, the current one marked. */
export function modeOptionGroups(modes: readonly DisplayMode[], current: DisplayMode | undefined): ModeOptionGroup[] {
  return groupModes(modes).map((g) => ({
    label: g.key,
    options: g.modes.map((m) => {
      const isCur = !!current && sameMode(current, m);
      return { value: modeValue(m), label: `${m.hz} Hz${isCur ? ' (current)' : ''}`, mode: m, current: isCur };
    }),
  }));
}

/** The Hz sample to attach to a mode entry: from the same display, taken at least 2 s after the change and no older than 6 s. */
export function pickMeasuredHz(last: { hz: number; at: number; displayId: number | null } | null, displayId: number, appliedAt: number, now: number): number | undefined {
  if (!last || last.displayId !== displayId || !(last.hz > 0)) return undefined;
  if (last.at < appliedAt + 2000 || now - last.at > 6000) return undefined;
  return Math.round(last.hz * 100) / 100;
}

/** Scorecard data of a 'mode' entry. */
export function modeEntryData(o: ModeOutcome, measuredHz?: number): ModeResult {
  const slim = (m: DisplayMode): { w: number; h: number; hz: number } => ({ w: m.w, h: m.h, hz: m.hz });
  return { from: slim(o.from), to: slim(o.to), kept: o.kept, ...(measuredHz !== undefined ? { measuredHz } : {}) };
}

/** Plain-words result line after a decision. */
export function outcomeMessage(o: ModeOutcome): string {
  if (o.kept) return `Kept ${fmtMode(o.to)}.`;
  switch (o.reason) {
    case 'timeout': return `No answer in time, so the display went back to ${fmtMode(o.from)}.`;
    case 'hotkey': return `Reverted to ${fmtMode(o.from)} (hotkey).`;
    case 'display-lost': return 'The display was disconnected, so the change was dropped.';
    default: return `Went back to ${fmtMode(o.from)}.`;
  }
}

// ---- DOM --------------------------------------------------------------------------------------------------------------------

export interface ModesDeps {
  api: GgxrApi;
  /** Container for the "Display mode" section (inside the display popover). */
  modeBox: HTMLElement;
  /** Container for the link line and its button. */
  linkBox: HTMLElement;
  /** The "Keep this mode?" modal (hidden element in panel.html); its card body is rebuilt here. */
  modal: HTMLElement;
  modalBody: HTMLElement;
  selectedDisplay: () => number | null;
}

export interface ModesUi {
  /** Re-read the mode list and link info of the selected display. */
  refresh(): void;
  /** True while the "Keep this mode?" dialog is up (the panel's controller handling must stand back). */
  promptActive(): boolean;
  /** Controller actions for the dialog: A keeps, B or Y reverts. */
  padActions(actions: readonly PadAction[]): void;
  /** Feed the live Hz measurement (kept for the 'mode' entry). */
  noteMeasured(m: MeasuredHz | null): void;
}

export function initModes(d: ModesDeps): ModesUi {
  const { api } = d;
  let seq = 0;
  let list: ModeListResult | null = null;
  let listId: number | null = null;
  let message = '';
  let busy = false;
  let prompt: ModePrompt | null = null;
  let appliedAt = 0;
  let lastMeasured: { hz: number; at: number; displayId: number | null } | null = null;
  let link: { id: number; reading?: LinkReading; error?: string; note?: string } | null = null;
  let tick: number | undefined;

  // --- mode section -----------------------------------------------------------------------------------------------------
  function renderModes(): void {
    const box = d.modeBox;
    box.replaceChildren(h('h2', 'sub-h', 'Display mode'));
    if (!list) { box.append(h('div', 'muted small', 'Reading modes...')); return; }
    if (!list.supported) {
      box.append(h('div', 'muted small', list.error ?? 'Mode switching is not available for this display or system (Windows only).'));
      return;
    }
    const id = d.selectedDisplay();
    const cur = list.current;
    if (cur) {
      const row = h('div', 'kv');
      row.append(h('span', 'k', 'Current mode'), h('span', 'v', fmtMode(cur)));
      box.append(row);
    }
    const sel = h('select', 'mode-select');
    sel.setAttribute('aria-label', 'Mode');
    for (const g of modeOptionGroups(list.modes, cur)) {
      const og = document.createElement('optgroup');
      og.label = g.label;
      for (const o of g.options) { const op = h('option', '', o.label); op.value = o.value; og.append(op); }
      sel.append(og);
    }
    const currentOpt = list.modes.find((m) => cur && sameMode(m, cur));
    if (currentOpt) sel.value = modeValue(currentOpt);
    const apply = btn('Apply', () => {
      const m = list?.modes.find((x) => modeValue(x) === sel.value);
      if (!m || id === null) return;
      void doApply(id, m);
    }, 'primary');
    apply.disabled = busy || !!list.pending || list.modes.length === 0;
    const row = h('div', 'row');
    row.append(sel, apply);
    if (list.original) {
      row.append(btn('Revert', () => { if (id !== null) void doRevert(id); }, '', `Back to ${fmtMode(list.original)}`));
    }
    box.append(row);
    if (list.original) box.append(h('div', 'muted small', `Changed by this app. Original mode: ${fmtMode(list.original)}.`));
    if (message) box.append(h('div', 'small mode-msg', message));
    box.append(h('p', 'muted small', MODE_NOTE));
  }

  async function doApply(id: number, m: DisplayMode): Promise<void> {
    busy = true; message = ''; renderModes();
    try {
      const r = await api.modesApply(id, { w: m.w, h: m.h, hz: m.hz });
      if (r.ok) appliedAt = Date.now(); else message = r.error ?? 'The mode could not be applied.';
    } catch (err) { message = `The mode could not be applied: ${String((err as Error).message ?? err)}`; }
    busy = false;
    await readModes();
  }

  async function doRevert(id: number): Promise<void> {
    busy = true; message = ''; renderModes();
    try {
      const r = await api.modesRevert(id);
      message = r.ok ? 'Back to the original mode.' : (r.error ?? 'Could not revert.');
    } catch (err) { message = `Could not revert: ${String((err as Error).message ?? err)}`; }
    busy = false;
    await readModes();
  }

  async function readModes(): Promise<void> {
    const id = d.selectedDisplay();
    const mine = ++seq;
    if (id === null) { list = { supported: false, error: 'No display selected.', modes: [] }; renderModes(); return; }
    let r: ModeListResult;
    try { r = await api.modesList(id); } catch { r = { supported: false, modes: [] }; }
    if (mine !== seq) return; // a newer read superseded this one
    list = r;
    listId = id;
    renderModes();
  }

  // --- link section -----------------------------------------------------------------------------------------------------
  function renderLink(): void {
    const box = d.linkBox;
    box.replaceChildren();
    if (!link) return;
    if (link.reading) {
      const reading = link.reading;
      const row = h('div', 'kv');
      row.append(h('span', 'k', 'Link'), h('span', 'v plain', linkLine(reading)));
      box.append(row);
      const extra = [reading.colorEncoding, reading.scanLine !== 'progressive' ? reading.scanLine : '', reading.pixelClockMHz ? `${reading.pixelClockMHz} MHz pixel clock` : ''].filter(Boolean).join(' · ');
      if (extra) box.append(h('div', 'muted small', extra));
      const id = link.id;
      const row2 = h('div', 'row');
      const add = btn('Add to scorecard', () => {
        add.disabled = true;
        void api.scorecardAddEntry(id, { id: newEntryId(), at: new Date().toISOString(), kind: 'link', data: linkEntryData(reading) })
          .then(() => { if (link) link.note = 'Added to the scorecard.'; renderLink(); })
          .catch(() => { add.disabled = false; });
      });
      row2.append(add);
      if (link.note) row2.append(h('span', 'muted small', link.note));
      box.append(row2);
    } else if (link.error) box.append(h('div', 'muted small', link.error));
  }

  async function readLink(): Promise<void> {
    const id = d.selectedDisplay();
    if (id === null) { link = null; renderLink(); return; }
    let r;
    try { r = await api.linkGet(id); } catch { r = { supported: false }; }
    if (id !== d.selectedDisplay()) return;
    link = r.link ? { id, reading: r.link } : r.supported || r.error ? { id, error: r.error ?? 'No link details for this display.' } : null;
    renderLink();
  }

  // --- keep dialog ------------------------------------------------------------------------------------------------------
  const keepBtn = btn('Keep this mode', () => answer('keep'), 'primary');
  const backBtn = btn('Go back', () => answer('revert'));

  function answer(a: 'keep' | 'revert'): void {
    if (prompt) api.modesAnswer(prompt.displayId, a);
  }

  // Built once and only its text is updated, so a click is never lost to a re-render.
  const pLabel = h('div'); const pNow = h('div', 'mono'); const pWas = h('div', 'muted'); const pCount = h('div', 'mode-count'); const pHint = h('p', 'muted small');
  const pFacts = h('div', 'prompt-facts'); pFacts.append(pLabel, pNow, pWas, pCount);
  const pActions = h('div', 'row prompt-actions'); pActions.append(keepBtn, backBtn);
  d.modalBody.replaceChildren(pFacts, pActions, pHint);

  function renderPrompt(): void {
    const p = prompt;
    d.modal.hidden = !p;
    if (!p) return;
    const t = promptText(p, Date.now());
    pLabel.textContent = p.label;
    pNow.textContent = t.now;
    pWas.textContent = t.was;
    pCount.textContent = t.countdown;
    pHint.textContent = t.hint;
  }

  function setPrompt(p: ModePrompt | null): void {
    const was = prompt;
    prompt = p;
    renderPrompt();
    if (p) {
      if (tick === undefined) tick = window.setInterval(renderPrompt, 250);
      if (!was) keepBtn.focus();
    } else {
      window.clearInterval(tick); tick = undefined;
    }
  }

  // Capture phase: while the dialog is up, Enter keeps and Esc goes back, and nothing else in the panel sees the key.
  window.addEventListener('keydown', (e) => {
    if (!prompt) return;
    e.preventDefault();
    e.stopPropagation();
    const a = modePromptKey(e.key);
    if (a) answer(a);
  }, true);

  api.onModePrompt((p) => { setPrompt(p); if (p === null) void readModes(); });
  api.onModeOutcome((o) => {
    message = outcomeMessage(o);
    const measured = pickMeasuredHz(lastMeasured, o.displayId, appliedAt, Date.now());
    void api.scorecardAddEntry(o.displayId, { id: newEntryId(), at: new Date().toISOString(), kind: 'mode', data: modeEntryData(o, measured) as unknown as Record<string, unknown> }).catch(() => undefined);
    void readModes();
  });

  return {
    refresh(): void {
      if (listId !== d.selectedDisplay()) { list = null; message = ''; }
      if (link && link.id !== d.selectedDisplay()) link = null;
      renderModes(); renderLink(); void readModes(); void readLink();
    },
    promptActive: () => prompt !== null,
    /** Controller actions while the "Keep this mode?" dialog is up (the panel polls the pad once and hands them over): A keeps, B or Y reverts. */
    padActions(actions: readonly PadAction[]): void { if (prompt) for (const a of modePromptPad(actions)) answer(a); },
    noteMeasured(m): void { lastMeasured = m ? { hz: m.hz, at: Date.now(), displayId: m.displayId } : null; },
  };
}
