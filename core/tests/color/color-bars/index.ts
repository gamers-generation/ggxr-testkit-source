// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, TestContext, TestModule } from '../../../types';
import { mountCanvas, type Stage } from '../shared';
import { hudText, paintBars, type Layout, type Variant } from './bars';

let ctx: TestContext | null = null;
let stage: Stage | null = null;
let layout: Layout = { variant: 'bars75', skin: true, near: true };

function apply(): void {
  stage?.redraw();
  ctx?.hud(hudText(layout));
}

function toggleVariant(): void {
  layout = { ...layout, variant: layout.variant === 'bars75' ? 'bars100' : 'bars75' };
  apply();
}

function read(p: Record<string, unknown>): void {
  layout = {
    variant: (p.variant === 'bars100' ? 'bars100' : 'bars75') as Variant,
    skin: p.skin !== false,
    near: p.near !== false,
  };
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    read(context.params);
    stage = mountCanvas(el, context, (g, w, h) => paintBars(g, w, h, layout));
    apply();
  },

  update(params) {
    read(params);
    apply();
  },

  key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    switch (e.key) {
      case '1': layout = { ...layout, variant: 'bars75' }; apply(); return true;
      case '2': layout = { ...layout, variant: 'bars100' }; apply(); return true;
      case ' ': case 'Spacebar': case 'ArrowRight': case 'ArrowLeft': toggleVariant(); return true;
      case 's': case 'S': layout = { ...layout, skin: !layout.skin }; apply(); return true;
      case 'n': case 'N': layout = { ...layout, near: !layout.near }; apply(); return true;
      default: return false;
    }
  },

  gesture(g: Gesture) {
    if (g === 'swipe-left' || g === 'swipe-right') { toggleVariant(); return true; }
    if (g === 'swipe-up') { layout = { ...layout, skin: !layout.skin }; apply(); return true; }
    if (g === 'swipe-down') { layout = { ...layout, near: !layout.near }; apply(); return true; }
    return false;
  },

  unmount() {
    stage?.dispose();
    stage = null;
    ctx = null;
  },
};

export default mod;
