// SPDX-License-Identifier: GPL-3.0-only
// Touchscreen, Multi-touch view: a numbered marker under each finger.
import type { TestContext, TestModule } from '../../../types';
import { feedTouches, Touches } from '../touch-test/touches';
import { mountShell, onAndroid, SWAP_REASON, type Shell } from '../touch-test/shell';

const BG = '#111214';
const RING = '#8a9cf0';
const TEXT = '#ffffff';
/** CSS px: wider than a fingertip, so the ring and number show around it. */
const RADIUS = 56;

export function createMultiTouch(): TestModule & { touches: Touches } {
  let root: HTMLElement | null = null;
  let ctx: TestContext | null = null;
  let shell: Shell | null = null;
  let saved = 0;
  let teardown: () => void = () => undefined;
  let resize: (() => void) | null = null;
  const touches = new Touches();

  const draw = (): void => {
    if (!shell) return;
    const { g, dpr, canvas } = shell;
    g.fillStyle = BG;
    g.fillRect(0, 0, canvas.width, canvas.height);
    for (const f of touches.list()) {
      const x = Math.round(f.x * dpr), y = Math.round(f.y * dpr), r = Math.round(RADIUS * dpr);
      g.fillStyle = RING; // 1 device-pixel cross through the reported point
      g.fillRect(0, y, canvas.width, 1);
      g.fillRect(x, 0, 1, canvas.height);
      g.strokeStyle = RING;
      g.lineWidth = Math.round(4 * dpr);
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = TEXT;
      g.font = `600 ${Math.round(32 * dpr)}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      // Above the finger, or below it near the top edge.
      g.fillText(String(f.n), x, y - r - 24 * dpr > 0 ? y - r - Math.round(22 * dpr) : y + r + Math.round(22 * dpr));
    }
    shell.setStatus(`Multi-touch: ${touches.count} touching now\nMost at once: ${touches.max}`);
  };

  const save = (): void => {
    if (!ctx || touches.max <= saved) return;
    saved = touches.max;
    ctx.log('score:touch', { maxTouches: touches.max, method: 'observed' });
  };

  const clear = (): void => { touches.max = touches.count; saved = 0; draw(); };

  function build(): void {
    if (!root || !ctx) return;
    const m = mountShell(root, ctx);
    shell = m.shell;
    let detach = (): void => undefined;
    if (shell) {
      detach = feedTouches(shell.canvas, window, touches, { change: draw });
      draw();
      // QA captures only (not a setting): markers without fingers, never saved.
      if (ctx.params.demoStrokes === true) {
        [[0.25, 0.55], [0.5, 0.4], [0.72, 0.6]].forEach(([fx, fy], i) => touches.down(-1 - i, fx * shell!.w, fy * shell!.h));
        saved = touches.max;
        draw();
      }
    }
    const onHide = (): void => save();
    window.addEventListener('pagehide', onHide);
    teardown = () => { window.removeEventListener('pagehide', onHide); detach(); m.remove(); };
  }

  const rebuild = (): void => { teardown(); touches.clear(); build(); };

  return {
    rawTouch: true,
    touches,
    mount(el, c) {
      root = el; ctx = c; saved = 0;
      touches.clear(); touches.max = 0;
      build();
      resize = () => { if (shell && (shell.w !== window.innerWidth || shell.h !== window.innerHeight)) rebuild(); };
      window.addEventListener('resize', resize);
    },
    gesture(g) { if (g === 'tap') clear(); return true; },
    key(e) {
      if (e.key !== 'c' && e.key !== 'C' && e.key !== ' ') return false;
      clear();
      return true;
    },
    busy: () => (shell && onAndroid() ? SWAP_REASON : null),
    displayChanged: rebuild,
    closing: save,
    unmount() {
      save();
      teardown();
      teardown = () => undefined;
      if (resize) window.removeEventListener('resize', resize);
      resize = null; shell = null; root = null; ctx = null;
      touches.clear();
    },
  };
}

export default createMultiTouch();
