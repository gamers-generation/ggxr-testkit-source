// SPDX-License-Identifier: GPL-3.0-only
// On-screen controller hints (small glyphs that match the detected layout) and the hold-to-close progress ring.
// Used by the panel (footer row), the test window (corner strip while a pad is in use or the HUD is on) and media players.
import type { PadInput } from '../runner/padinput';
import './padhints.css';
import { hintsFor, type HintContext, type PadLayout } from '../runner/padconfig';

/** Colour class for a face-button name: a (south), b (east), x (west), y (north), or '' (no colour). */
export function glyphKind(layout: PadLayout, name: string): '' | 'a' | 'b' | 'x' | 'y' {
  if (layout === 'xbox') return name === 'A' ? 'a' : name === 'B' ? 'b' : name === 'X' ? 'x' : name === 'Y' ? 'y' : '';
  if (layout === 'playstation') return name === '\u2715' ? 'a' : name === '\u25CB' ? 'b' : name === '\u25A1' ? 'x' : name === '\u25B3' ? 'y' : '';
  return '';
}

function glyph(layout: PadLayout, name: string): HTMLElement {
  const el = document.createElement('span');
  const kind = glyphKind(layout, name);
  el.className = `ph-key${kind ? ` g-${kind}` : ''}${name.length > 2 ? ' wide' : ''}`;
  el.textContent = name;
  return el;
}

export interface PadHintsOpts {
  /** Keep the strip on (HUD on, panel footer). Otherwise it fades out after `idleMs` without controller input. */
  pinned?: () => boolean;
  idleMs?: number;
  /** Never show (screenshot / timing runs). */
  suppressed?: () => boolean;
  /** Panel footer row (in the page flow) instead of a floating strip. */
  dock?: boolean;
}

export class PadHints {
  readonly el: HTMLDivElement;
  private ring: HTMLDivElement;
  private arc: SVGCircleElement;
  private lastInput = 0;
  private key = '';

  constructor(parent: HTMLElement, private pad: PadInput, private context: () => HintContext, private opts: PadHintsOpts = {}) {
    this.el = document.createElement('div');
    this.el.className = `pad-hints${opts.dock ? ' dock' : ''}`;
    this.el.hidden = true;
    parent.append(this.el);
    this.ring = document.createElement('div');
    this.ring.className = 'pad-ring';
    this.ring.hidden = true;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 48 48');
    const track = document.createElementNS(NS, 'circle');
    track.setAttribute('cx', '24'); track.setAttribute('cy', '24'); track.setAttribute('r', '20'); track.setAttribute('class', 'track');
    this.arc = document.createElementNS(NS, 'circle');
    for (const [k, v] of [['cx', '24'], ['cy', '24'], ['r', '20'], ['class', 'arc'], ['transform', 'rotate(-90 24 24)'], ['stroke-dasharray', String(2 * Math.PI * 20)], ['stroke-dashoffset', String(2 * Math.PI * 20)]]) this.arc.setAttribute(k, v);
    svg.append(track, this.arc);
    const lab = document.createElement('span');
    lab.textContent = 'Closing';
    this.ring.append(svg, lab);
    parent.append(this.ring);
    pad.onChange(() => this.refresh());
  }

  /** Controller input happened: show the strip again. */
  nudge(now: number): void { this.lastInput = now; this.refresh(now); }

  refresh(now = performance.now()): void {
    const on = this.pad.connected && !this.opts.suppressed?.();
    const show = on && (this.opts.pinned?.() === true || this.opts.idleMs === undefined || now - this.lastInput < this.opts.idleMs);
    this.el.hidden = !on;
    this.el.classList.toggle('idle', on && !show);
    if (!on) return;
    const layout = this.pad.layout;
    const hints = hintsFor(this.context(), layout, this.pad.getSettings().bindings);
    const k = layout + JSON.stringify(hints);
    if (k === this.key) return;
    this.key = k;
    this.el.className = `pad-hints${this.opts.dock ? ' dock' : ''} l-${layout}${show ? '' : ' idle'}`;
    this.el.replaceChildren();
    for (const h of hints) {
      const item = document.createElement('span');
      item.className = 'ph';
      for (const part of h.key.split(' ')) if (part) item.append(part === 'Hold' ? Object.assign(document.createElement('em'), { textContent: 'Hold' }) : glyph(layout, part));
      const lab = document.createElement('span');
      lab.className = 'ph-lab';
      lab.textContent = h.label;
      item.append(lab);
      this.el.append(item);
    }
  }

  /** Close-hold progress 0..1; the ring shows once the hold is clearly deliberate. */
  setProgress(p: number): void {
    this.ring.hidden = !(p > 0.1);
    if (!this.ring.hidden) this.arc.setAttribute('stroke-dashoffset', String(2 * Math.PI * 20 * (1 - Math.min(1, p))));
  }
}
