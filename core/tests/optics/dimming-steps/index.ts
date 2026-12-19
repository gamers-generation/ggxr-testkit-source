// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, TestContext, TestModule } from '../../../types';
import { CanvasHost } from '../common';
import { clampLevel, labelText, renderDimming } from './geometry';

let host: CanvasHost | null = null;
let ctx: TestContext | null = null;
let level = 0;
let N = 9;

const readN = (p: Record<string, unknown>): number => {
  const v = Math.round(Number(p.steps));
  return Number.isFinite(v) ? Math.min(20, Math.max(1, v)) : 9;
};

function show(logIt: boolean): void {
  host?.redraw();
  ctx?.hud(`${labelText(level, N)}  (reference scene: bars 0-100% in 10% codes, white patch, white text)`);
  if (logIt) ctx?.log('dimming-step', { level, of: N });
}

function go(to: number): void {
  const l = clampLevel(to, N);
  if (l === level) return;
  level = l;
  show(true);
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    N = readN(context.params);
    level = clampLevel(Number(context.params.start ?? 0) || 0, N);
    host = new CanvasHost(el, context, (g, w, h) => renderDimming(g, w, h, level, N));
    show(true);
  },
  update(params) {
    const n = readN(params);
    if (n !== N) { N = n; level = clampLevel(level, N); }
    show(false);
  },
  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.key === ' ' || e.key === 'Spacebar' || e.key === 'ArrowRight') { go(level + 1); return true; }
    if (e.key === 'ArrowLeft') { go(level - 1); return true; }
    if (e.key === 'Home') { go(0); return true; }
    if (e.key === 'End') { go(N); return true; }
    if (/^[0-9]$/.test(e.key)) { go(Number(e.key)); return true; }
    return false;
  },
  gesture(g: Gesture) {
    if (g === 'swipe-left' || g === 'tap') { go(level + 1); return true; }
    if (g === 'swipe-right') { go(level - 1); return true; }
    return false;
  },
  unmount() {
    host?.destroy();
    host = null; ctx = null;
  },
};

export default mod;
