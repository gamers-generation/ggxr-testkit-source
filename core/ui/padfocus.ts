// SPDX-License-Identifier: GPL-3.0-only
// Controller focus helpers shared by the panel and the Android launcher: which controls a pad can reach, spatial D-pad
// movement between them, and changing the focused control with the right stick.
import { adjustIndex, adjustNumber } from '../runner/padadjust';

export type Dir = 'up' | 'down' | 'left' | 'right';
export interface Box { x: number; y: number; w: number; h: number }

/** Index of the box to move to from `cur` in direction `dir` (spatial navigation); -1 when nothing lies that way.
 *  Candidates must be mostly in the direction; the nearest wins, with sideways offset counting double. cur < 0 picks the
 *  first box in reading order. */
export function spatialNext(boxes: readonly Box[], cur: number, dir: Dir): number {
  if (boxes.length === 0) return -1;
  if (cur < 0 || cur >= boxes.length) {
    let best = 0;
    boxes.forEach((b, i) => { const o = boxes[best]; if (b.y < o.y - 4 || (Math.abs(b.y - o.y) <= 4 && b.x < o.x)) best = i; });
    return best;
  }
  const c = boxes[cur];
  const cx = c.x + c.w / 2; const cy = c.y + c.h / 2;
  let best = -1; let bestScore = Infinity;
  boxes.forEach((b, i) => {
    if (i === cur) return;
    const dx = b.x + b.w / 2 - cx; const dy = b.y + b.h / 2 - cy;
    const along = dir === 'right' ? dx : dir === 'left' ? -dx : dir === 'down' ? dy : -dy;
    const across = Math.abs(dir === 'left' || dir === 'right' ? dy : dx);
    if (along <= 1 || across > along * 2 + 40) return;
    const score = along + across * 2;
    if (score < bestScore) { bestScore = score; best = i; }
  });
  return best;
}

const SELECTOR = 'button, input:not([type=hidden]), select, textarea, a[href], summary, [tabindex="0"]';
const shown = (el: HTMLElement): boolean => (typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.offsetParent !== null);
/** Visible, enabled controls inside `root` (reading order). [data-pad-skip] is for touch-only surfaces. */
export function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(SELECTOR)).filter((el) => !(el as HTMLButtonElement).disabled && !el.hasAttribute('data-pad-skip') && shown(el));
}

const TEXT_TYPES = ['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time'];
/** A visible text field (the user may be typing there): the default focus never takes over from it. */
export function isTyping(el: unknown): boolean {
  const e = el as HTMLInputElement | null;
  if (!e || !e.tagName) return false;
  const t = e.tagName.toUpperCase();
  return (t === 'TEXTAREA' || (t === 'INPUT' && TEXT_TYPES.includes(e.type)) || e.isContentEditable === true) && shown(e);
}

const boxOf = (el: HTMLElement): Box => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };

/** The nearest box in the half plane that way: used when nothing lies in the direction proper, so that no control is a trap
 *  (up / down only; left / right at the edge of a row stay put). */
export function fallbackNext(boxes: readonly Box[], cur: number, dir: Dir): number {
  if (cur < 0 || (dir !== 'up' && dir !== 'down')) return -1;
  const c = boxes[cur];
  let best = -1; let bestScore = Infinity;
  boxes.forEach((b, i) => {
    if (i === cur) return;
    const dy = b.y + b.h / 2 - (c.y + c.h / 2);
    const along = dir === 'down' ? dy : -dy;
    if (along <= Math.min(c.h, b.h) / 2) return;
    const score = along * 4 + Math.abs(b.x + b.w / 2 - (c.x + c.w / 2));
    if (score < bestScore) { bestScore = score; best = i; }
  });
  return best;
}

/** Where a press goes from `cur`: spatial navigation, else the fallback; -1 = stay. */
export function nextIndex(boxes: readonly Box[], cur: number, dir: Dir): number {
  const i = spatialNext(boxes, cur, dir);
  return i >= 0 ? i : fallbackNext(boxes, cur, dir);
}

/** The box whose centre is nearest to `to` (focus after a re-render). */
export function nearestBox(boxes: readonly Box[], to: Box): number {
  let best = -1; let bestD = Infinity;
  boxes.forEach((b, i) => {
    const d = Math.hypot(b.x + b.w / 2 - (to.x + to.w / 2), b.y + b.h / 2 - (to.y + to.h / 2));
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

function focusEl(el: HTMLElement): HTMLElement {
  el.focus();
  el.scrollIntoView({ block: 'nearest' });
  return el;
}

/** Move focus within `root` by direction; returns the newly focused element or null. */
export function moveFocus(root: HTMLElement, dir: Dir, doc: { activeElement: unknown } = document): HTMLElement | null {
  const els = focusables(root);
  const i = nextIndex(els.map(boxOf), els.indexOf(doc.activeElement as HTMLElement), dir);
  return i < 0 ? null : focusEl(els[i]);
}

/** Colours a controller can pick in a colour input (its native picker cannot be driven with a pad). */
export const PAD_COLOURS = ['#000000', '#404040', '#808080', '#c0c0c0', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#00ffff', '#ff00ff', '#ffff00'];

const tag = (el: HTMLElement): string => el.tagName.toUpperCase();
const inputType = (el: HTMLElement): string => (tag(el) === 'INPUT' ? (el as HTMLInputElement).type : '');
/** A slider, number, select or colour: A engages it, left / right change it, A or Y leaves. */
export const isValueControl = (el: HTMLElement): boolean => tag(el) === 'SELECT' || ['range', 'number', 'color'].includes(inputType(el));

/** Change a control by `steps` (positive = up / increase) and let its own handlers see it. */
export function adjustControl(el: HTMLElement, steps: number): void {
  const t = tag(el);
  const type = inputType(el);
  if (type === 'range' || type === 'number') {
    const i = el as HTMLInputElement;
    const num = (v: string): number | undefined => (v === '' ? undefined : Number(v));
    i.value = String(adjustNumber(Number(i.value) || 0, steps, num(i.min), num(i.max), num(i.step)));
  } else if (type === 'checkbox') (el as HTMLInputElement).checked = steps > 0;
  else if (type === 'color') {
    const i = el as HTMLInputElement;
    const at = PAD_COLOURS.indexOf(i.value.toLowerCase());
    i.value = PAD_COLOURS[adjustIndex(at < 0 ? (steps > 0 ? -1 : PAD_COLOURS.length) : at, steps, PAD_COLOURS.length)];
  } else if (t === 'SELECT') {
    const s = el as HTMLSelectElement;
    s.selectedIndex = adjustIndex(s.selectedIndex, steps, s.options.length);
  } else return;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Where the controller is: a dialog, a menu or the page itself. Focus never leaves the layer's root. */
export interface Layer { key: string; root: HTMLElement }
export const PAGE_LAYER = 'page';
/** The screen under the page layer: `screen` names it (a change asks for a new default focus), `main` is the control that
 *  gets it, or null where nothing may be focused for the user (a Quick check question). */
export interface PageFocus { screen: string; main: (() => HTMLElement | null) | null }
const ENGAGED_CLASS = 'pad-engaged';
/** On the focused control. The page's :focus style goes away while another window has the focus (on Android the test
 *  window on the second screen takes it), but the controller still drives this page. */
export const FOCUS_CLASS = 'pad-focus';

/** Controller focus over the whole screen: spatial moves, engaging sliders and selects, and remembering where the focus
 *  was, so that it comes back after a dialog or menu closes and survives a re-render. Call sync() every frame. */
export class PadNav {
  private layerKey = PAGE_LAYER;
  private saved = new Map<string, { el: HTMLElement; box: Box }>();
  private engagedEl: HTMLElement | null = null;
  private marked: HTMLElement | null = null;

  private screen: string | null = null;
  private pending = false;

  constructor(private layer: () => Layer, private doc: { activeElement: unknown } = document, private page?: () => PageFocus) {}

  /** A controller connected (or the page came back into view): the next sync() may place the default focus again. */
  arm(): void { this.pending = true; }

  get engaged(): HTMLElement | null { return this.engagedEl; }

  /** The focused control of the current layer, or null. */
  focused(): HTMLElement | null {
    const el = this.doc.activeElement as HTMLElement | null;
    return el && focusables(this.layer().root).includes(el) ? el : null;
  }

  /** Follow layer changes (opening: the default control; closing: back where the focus was) and remember the focus. */
  sync(): void {
    const { key, root } = this.layer();
    if (key !== this.layerKey) {
      this.leave();
      if (this.layerKey !== PAGE_LAYER) this.saved.delete(this.layerKey);
      this.layerKey = key;
      // Not after a screen change behind the dialog or menu: that screen gets its own default below.
      if (key === PAGE_LAYER && !this.focused() && (!this.page || this.page().screen === this.screen)) this.restore();
    }
    // A dialog or menu always holds the focus, also while its content is still being drawn.
    if (key !== PAGE_LAYER && !this.focused() && !this.restore()) {
      const els = focusables(root);
      const def = els.find((e) => e.hasAttribute('data-pad-default')) ?? els[0];
      if (def) focusEl(def);
    }
    if (key === PAGE_LAYER) this.defaultFocus(root);
    const cur = this.focused();
    if (cur) this.saved.set(key, { el: cur, box: boxOf(cur) });
    if (this.engagedEl && cur !== this.engagedEl) this.leave();
    if (cur !== this.marked) { this.marked?.classList?.remove(FOCUS_CLASS); cur?.classList?.add(FOCUS_CLASS); this.marked = cur; }
  }

  /** A screen with nothing focused gets its main control. An existing focus and a text field are left alone. */
  private defaultFocus(root: HTMLElement): void {
    if (!this.page) return;
    const { screen, main } = this.page();
    if (screen !== this.screen) { this.screen = screen; this.pending = true; }
    if (!main) return;
    if (this.focused() || isTyping(this.doc.activeElement)) { this.pending = false; return; }
    if (!this.pending) {
      // A re-render replaced the focused element.
      if (this.saved.get(PAGE_LAYER)?.el.isConnected === false) this.restore();
      return;
    }
    const el = main(); // may not be drawn yet: then try again on the next frame
    if (el && focusables(root).includes(el)) { focusEl(el); this.pending = false; }
  }

  /** Put the focus back where it last was in this layer (the same element, else the nearest one). */
  restore(): HTMLElement | null {
    const { key, root } = this.layer();
    const was = this.saved.get(key);
    if (!was) return null;
    const els = focusables(root);
    if (els.includes(was.el)) return focusEl(was.el);
    const i = nearestBox(els.map(boxOf), was.box);
    return i < 0 ? null : focusEl(els[i]);
  }

  /** D-pad / left stick. While a control is engaged, left / right change it and up / down do nothing. */
  move(dir: Dir): void {
    if (this.engagedEl) {
      if (dir === 'left' || dir === 'right') adjustControl(this.engagedEl, dir === 'right' ? 1 : -1);
      return;
    }
    const { root } = this.layer();
    if (!this.focused()) this.restore();
    moveFocus(root, dir, this.doc);
    this.sync();
  }

  /** A: engage or leave a value control, else press the focused one. False = nothing was focused (it now is, if it can be). */
  activate(): boolean {
    if (this.engagedEl) { this.leave(); return true; }
    const el = this.focused();
    if (!el) { if (!this.restore()) moveFocus(this.layer().root, 'down', this.doc); return false; }
    if (isValueControl(el)) { this.engagedEl = el; el.classList.add(ENGAGED_CLASS); }
    else el.click();
    return true;
  }

  /** Leave the engaged control. True when there was one. */
  leave(): boolean {
    if (!this.engagedEl) return false;
    this.engagedEl.classList.remove(ENGAGED_CLASS);
    this.engagedEl = null;
    return true;
  }

  /** Right stick: change the focused value (or a checkbox). */
  adjust(steps: number): void {
    const el = this.focused();
    if (el && steps !== 0) adjustControl(el, steps);
  }
}
