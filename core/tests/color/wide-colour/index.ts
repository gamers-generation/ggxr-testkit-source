// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { DISCLAIMER, DISCLAIMER_ANDROID, SWATCHES } from './info';

let root: HTMLDivElement | null = null;
let ctx: TestContext | null = null;

/** The Android shim names its platform; the desktop preload and the browser client do not. */
const onAndroid = (): boolean => typeof window !== 'undefined' && window.ggxr?.platform === 'android';

function draw(): void {
  if (!root || !ctx) return;
  root.textContent = '';
  const title = document.createElement('div');
  title.textContent = 'Wide colour';
  title.style.cssText = 'font-size:5vmin;font-weight:700;margin-bottom:1.5vmin';
  root.appendChild(title);
  const sw = document.createElement('div');
  sw.style.cssText = 'display:flex;gap:2vmin;margin-top:3vmin';
  for (const s of SWATCHES) {
    const box = document.createElement('div');
    box.style.cssText = 'flex:1;min-width:0';
    const chip = document.createElement('div');
    // Fallback to sRGB red first; a browser that understands color() overrides it.
    chip.style.cssText = `height:18vmin;background:#ff0000;background:${s.css}`;
    const cap = document.createElement('div');
    cap.textContent = `${s.label} (${s.css})`;
    cap.style.cssText = 'font-size:2.2vmin;margin-top:0.8vmin;color:#e8e8e8;word-break:break-word';
    box.append(chip, cap);
    sw.appendChild(box);
  }
  root.appendChild(sw);

  const note = document.createElement('div');
  note.textContent = onAndroid() ? DISCLAIMER_ANDROID : DISCLAIMER;
  note.style.cssText = 'font-size:2.4vmin;margin-top:2.5vmin;color:#c9c9c9';
  root.appendChild(note);
  ctx.hud('Wide colour (viewer, not a measurement)');
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;box-sizing:border-box;padding:4vmin 5vmin;background:#101010;color:#fff;font-family:system-ui,Segoe UI,Arial,sans-serif;overflow:hidden';
    el.appendChild(root);
    draw();
  },

  unmount() {
    root?.remove();
    root = null;
    ctx = null;
  },
};

export default mod;
