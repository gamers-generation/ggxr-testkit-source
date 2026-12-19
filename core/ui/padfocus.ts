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

const SELECTOR = 'button, input:not([type=hidden]), select, textarea, a[href], [tabindex="0"]';
/** Visible, enabled controls inside `root` (reading order). */
export function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(SELECTOR)).filter((el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null);
}

/** Move focus within `root` by direction; returns the newly focused element or null. */
export function moveFocus(root: HTMLElement, dir: Dir): HTMLElement | null {
  const els = focusables(root);
  const cur = els.indexOf(document.activeElement as HTMLElement);
  const boxes = els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const i = spatialNext(boxes, cur, dir);
  if (i < 0) return null;
  els[i].focus();
  els[i].scrollIntoView({ block: 'nearest' });
  return els[i];
}

/** Change a control by `steps` (positive = up / increase) and let its own handlers see it. */
export function adjustControl(el: HTMLElement, steps: number): void {
  if (el instanceof HTMLInputElement) {
    if (el.type === 'range' || el.type === 'number') {
      const num = (v: string): number | undefined => (v === '' ? undefined : Number(v));
      el.value = String(adjustNumber(Number(el.value) || 0, steps, num(el.min), num(el.max), num(el.step)));
    } else if (el.type === 'checkbox') el.checked = steps > 0;
    else return;
  } else if (el instanceof HTMLSelectElement) {
    el.selectedIndex = adjustIndex(el.selectedIndex, steps, el.options.length);
  } else return;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
