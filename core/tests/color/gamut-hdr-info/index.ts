// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { DISCLAIMER, SWATCHES, buildRows, readMediaFlags, type Level } from './info';

let root: HTMLDivElement | null = null;
let ctx: TestContext | null = null;
let onResize: (() => void) | null = null;

const COLORS: Record<Level, string> = { ok: '#5be37d', no: '#ff6b6b', na: '#e8e8e8' };

function supports(v: string): boolean | null {
  try {
    return typeof CSS !== 'undefined' && CSS.supports ? CSS.supports('color', v) : null;
  } catch { return null; }
}

function draw(): void {
  if (!root || !ctx) return;
  const mm = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? (q: string) => window.matchMedia(q) : null;
  const rows = buildRows({
    flags: readMediaFlags(mm),
    display: ctx.display,
    cssP3: supports('color(display-p3 1 0 0)'),
    cssRec2020: supports('color(rec2020 1 0 0)'),
  });
  root.textContent = '';
  const title = document.createElement('div');
  title.textContent = 'Gamut and HDR indicator';
  title.style.cssText = 'font-size:5vmin;font-weight:700;margin-bottom:1.5vmin';
  root.appendChild(title);

  const grid = document.createElement('div');
  grid.style.cssText = 'display:grid;grid-template-columns:max-content 1fr;column-gap:3vmin;row-gap:0.8vmin;font-size:3vmin;line-height:1.25';
  for (const r of rows) {
    const k = document.createElement('div');
    k.textContent = r.label;
    k.style.color = '#9aa0a6';
    const v = document.createElement('div');
    v.textContent = r.value;
    v.style.cssText = `color:${COLORS[r.level]};font-weight:600`;
    grid.append(k, v);
  }
  root.appendChild(grid);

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
  note.textContent = DISCLAIMER;
  note.style.cssText = 'font-size:2.4vmin;margin-top:2.5vmin;color:#c9c9c9';
  root.appendChild(note);
  ctx.hud('Gamut / HDR indicator (viewer, not a measurement)');
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;box-sizing:border-box;padding:4vmin 5vmin;background:#101010;color:#fff;font-family:system-ui,Segoe UI,Arial,sans-serif;overflow:hidden';
    el.appendChild(root);
    onResize = () => {
      if (ctx) {
        ctx.display.width = window.innerWidth || ctx.display.width;
        ctx.display.height = window.innerHeight || ctx.display.height;
      }
      draw();
    };
    window.addEventListener('resize', onResize);
    draw();
  },

  update() { draw(); },

  key(e) {
    if (e.key === 'r' || e.key === 'R') { draw(); return true; }
    return false;
  },

  gesture(g) {
    if (g === 'tap') { draw(); return true; }
    return false;
  },

  unmount() {
    if (onResize) window.removeEventListener('resize', onResize);
    onResize = null;
    root?.remove();
    root = null;
    ctx = null;
  },
};

export default mod;
