// SPDX-License-Identifier: GPL-3.0-only
import type { Gesture, TestContext, TestModule } from '../../../types';
import { CanvasHost, clamp } from '../common';
import {
  EDGES, fullFrame, frameH, frameW, hitEdge, isVertical, nudge, renderFrame, setEdge,
  type Edge, type Frame,
} from './frame';
import {
  READINGS_NEEDED, loadFov, resultFromReadings, resultLines, saveFov, spreadPx, storageKey,
  computeFov, type FovInputs, type FovResult, type Reading,
} from './fov';

let host: CanvasHost | null = null;
let ctx: TestContext | null = null;
let panel: HTMLDivElement | null = null;
let frame: Frame = { left: 0, right: 1, top: 0, bottom: 1 };
let active: Edge = 'right';
let readings: Reading[] = [];
let inputs = { distanceCm: 300, widthCm: 100, heightCm: 0, viewDistM: 4 };
let drag: { edge: Edge; id: number } | null = null;
let lastDragEnd = 0;
let hidden = false;
let els: Record<string, HTMLElement> = {};
let lastResult: FovResult | null = null;

const numOr = (v: unknown, d: number): number => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);

function readParams(p: Record<string, unknown>): void {
  inputs = {
    distanceCm: numOr(p.distanceCm, 300),
    widthCm: numOr(p.markerWidthCm, 100),
    heightCm: numOr(p.markerHeightCm, 0),
    viewDistM: numOr(p.viewDistM, 4) || 4,
  };
}

function fovInputs(): FovInputs {
  return { ...inputs, screenW: host?.w ?? 0, screenH: host?.h ?? 0 };
}

function reportedSize(): { w: number; h: number } | undefined {
  return ctx?.display.identity?.reportedSizeCm;
}

function refresh(): void {
  if (!host || !ctx) return;
  host.redraw();
  const fw = frameW(frame), fh = frameH(frame);
  const n = readings.length;
  const fi = fovInputs();
  const final = n > 0 ? resultFromReadings(fi, readings) : null;
  const live = computeFov(fi, fw, fh);
  const shown = final ?? live;
  lastResult = shown;
  const lines = shown ? resultLines(shown, reportedSize()) : ['Enter distance and marker width to get results.'];
  const prog = n >= READINGS_NEEDED
    ? `Done: ${n} readings (${readings.map((r) => r.frameW).join(', ')} px, spread ${spreadPx(readings)} px). Enter starts a new set.`
    : `Reading ${n + 1} of ${READINGS_NEEDED}: put the frame edges on the marks, then Enter / Take reading.`;
  if (els.size) els.size.textContent = `Frame ${fw} x ${fh} device px (screen ${host.w} x ${host.h}). Active edge: ${active}`;
  if (els.progress) els.progress.textContent = prog;
  if (els.kind) els.kind.textContent = final ? `Result (mean of ${n} reading${n > 1 ? 's' : ''})` : 'Live estimate from the current frame';
  els.results?.replaceChildren();
  lines.forEach((l, i) => {
    const d = document.createElement('div');
    d.textContent = l;
    d.style.cssText = i === 0 ? 'font:bold 34px sans-serif;margin:6px 0' : i < 3 ? 'font:bold 24px sans-serif;margin:4px 0' : 'font:16px sans-serif;color:#9cf;margin:6px 0';
    els.results?.appendChild(d);
  });
  if (panel) panel.style.display = hidden ? 'none' : 'block';
  ctx.hud(`FOV overlay  frame ${fw}x${fh}px  readings ${n}/${READINGS_NEEDED}  ` + (shown
    ? `H ${shown.fovH.toFixed(1)} V ${shown.fovV.toFixed(1)} D ${shown.fovD.toFixed(1)} deg  ${shown.ppd.toFixed(1)} PPD  ~${Math.round(shown.equivalent.diagIn)}" at ${shown.equivalent.distM} m`
    : 'inputs missing'));
}

function takeReading(): void {
  if (!host || !ctx) return;
  if (readings.length >= READINGS_NEEDED) readings = [];
  readings.push({ frameW: frameW(frame), frameH: frameH(frame) });
  if (readings.length === READINGS_NEEDED) {
    const result = resultFromReadings(fovInputs(), readings);
    if (result) {
      const store = (globalThis as { localStorage?: Storage }).localStorage;
      const key = storageKey(ctx.display.identity, host.w, host.h);
      saveFov(store, key, { savedAt: new Date().toISOString(), inputs: fovInputs(), readings: [...readings], result });
      ctx.log('fov-result', { key, inputs: fovInputs(), readings, result, reportedSizeCm: reportedSize() });
    }
  } else {
    ctx.log('fov-reading', { n: readings.length, frameW: frameW(frame), frameH: frameH(frame) });
  }
  refresh();
}

function field(label: string, key: keyof typeof inputs, step: string): HTMLElement {
  const wrap = document.createElement('label');
  wrap.style.cssText = 'display:inline-block;margin:0 10px 6px 0;font:14px sans-serif';
  wrap.textContent = label + ' ';
  const inp = document.createElement('input');
  inp.type = 'number'; inp.step = step; inp.min = '0';
  inp.value = String(inputs[key]);
  inp.style.cssText = 'width:84px;background:#111;color:#fff;border:1px solid #666;font:14px sans-serif;padding:2px';
  inp.addEventListener('input', () => { inputs[key] = numOr(inp.value, 0); refresh(); });
  inp.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); });
  wrap.appendChild(inp);
  return wrap;
}

function buildPanel(el: HTMLElement): void {
  panel = document.createElement('div');
  panel.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);max-width:70vw;padding:14px 18px;background:#000;color:#fff;border:1px solid #444;font:14px sans-serif;text-align:left;user-select:none';
  const title = document.createElement('div');
  title.textContent = 'FOV measurement (real-world overlay)';
  title.style.cssText = 'font:bold 16px sans-serif;margin-bottom:8px';
  panel.appendChild(title);
  panel.appendChild(field('Distance d (cm)', 'distanceCm', '1'));
  panel.appendChild(field('Marker width w (cm)', 'widthCm', '0.1'));
  panel.appendChild(field('Marker height h (cm, optional)', 'heightCm', '0.1'));
  panel.appendChild(field('View distance (m)', 'viewDistM', '0.5'));
  const mk = (): HTMLDivElement => { const d = document.createElement('div'); d.style.margin = '4px 0'; panel!.appendChild(d); return d; };
  els.size = mk();
  els.progress = mk();
  const btn = document.createElement('button');
  btn.textContent = 'Take reading (Enter)';
  btn.style.cssText = 'font:bold 16px sans-serif;padding:8px 14px;margin:6px 8px 6px 0;background:#222;color:#fff;border:1px solid #888';
  btn.addEventListener('click', takeReading);
  const undo = document.createElement('button');
  undo.textContent = 'Undo (Backspace)';
  undo.style.cssText = btn.style.cssText;
  undo.addEventListener('click', () => { readings.pop(); refresh(); });
  panel.appendChild(btn);
  panel.appendChild(undo);
  els.kind = mk();
  els.kind.style.color = '#aaa';
  els.results = mk();
  const tip = mk();
  tip.style.cssText = 'font:13px sans-serif;color:#aaa;max-width:560px';
  tip.textContent = 'Tip: close one eye, or measure each eye separately and average the two. Drag the yellow handles (or press 1-4 / Tab to pick an edge and use the arrow keys: 1 px, Shift = 10 px). H hides this panel.';
  const prev = loadFov((globalThis as { localStorage?: Storage }).localStorage, storageKey(ctx?.display.identity, host?.w ?? 0, host?.h ?? 0));
  if (prev) {
    const d = mk();
    d.style.cssText = 'font:13px sans-serif;color:#888';
    d.textContent = `Last saved for this display: H ${prev.result.fovH.toFixed(1)} deg, PPD ${prev.result.ppd.toFixed(1)} (${prev.savedAt.slice(0, 10)})`;
  }
  el.appendChild(panel);
}

function onDown(e: PointerEvent): void {
  if (!host) return;
  const p = host.toDevice(e);
  const edge = hitEdge(frame, p.x, p.y, 40);
  if (!edge) return;
  active = edge;
  drag = { edge, id: e.pointerId };
  host.canvas.setPointerCapture?.(e.pointerId);
  e.stopPropagation(); // dragging a handle wins over the host swipe recogniser
  refresh();
}
function onMove(e: PointerEvent): void {
  if (!host || !drag || e.pointerId !== drag.id) return;
  const p = host.toDevice(e);
  frame = setEdge(frame, drag.edge, isVertical(drag.edge) ? p.x : p.y, host.w, host.h);
  refresh();
  e.stopPropagation();
}
function onUp(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.id) return;
  drag = null;
  lastDragEnd = Date.now();
  e.stopPropagation();
}

function cycleEdge(d: 1 | -1): void {
  active = EDGES[(EDGES.indexOf(active) + d + EDGES.length) % EDGES.length];
  refresh();
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    readParams(context.params);
    host = new CanvasHost(el, context, (g, w, h) => {
      if (frame.right <= 1 || frame.right > w || frame.bottom > h) frame = fullFrame(w, h);
      renderFrame(g, w, h, frame, active);
    });
    frame = fullFrame(host.w, host.h);
    host.canvas.addEventListener('pointerdown', onDown);
    host.canvas.addEventListener('pointermove', onMove);
    host.canvas.addEventListener('pointerup', onUp);
    host.canvas.addEventListener('pointercancel', onUp);
    el.style.position = el.style.position || 'relative';
    buildPanel(el);
    refresh();
  },
  busy: () => (readings.length > 0 && readings.length < READINGS_NEEDED ? 'FOV readings are half done on this display (finish them or press N)' : null),
  update(params) { readParams(params); readings = []; panel?.querySelectorAll('input').forEach((i, k) => { i.value = String([inputs.distanceCm, inputs.widthCm, inputs.heightCm, inputs.viewDistM][k]); }); refresh(); },
  key(e) {
    const t = e.target as Element | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return false;
    if (!host || e.ctrlKey || e.metaKey || e.altKey) return false;
    const step = e.shiftKey ? 10 : 1;
    switch (e.key) {
      case 'Enter': takeReading(); return true;
      case 'Backspace': readings.pop(); refresh(); return true;
      case 'n': case 'N': readings = []; refresh(); return true;
      case 'f': case 'F': frame = fullFrame(host.w, host.h); refresh(); return true;
      case 'h': case 'H': hidden = !hidden; refresh(); return true;
      case '1': active = 'left'; refresh(); return true;
      case '2': active = 'right'; refresh(); return true;
      case '3': active = 'top'; refresh(); return true;
      case '4': active = 'bottom'; refresh(); return true;
      case 'Tab': cycleEdge(e.shiftKey ? -1 : 1); return true;
      case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': {
        const horiz = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
        if (horiz !== isVertical(active)) return false; // arrow axis must match the active edge's axis
        const dir = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
        frame = nudge(frame, active, dir * step, host.w, host.h);
        refresh();
        return true;
      }
      default: return false;
    }
  },
  /** Swipe left / right cycle the active edge. Tap is deliberately NOT handled (taps hit the
   *  on-screen buttons); dragging a handle wins over swipes. */
  gesture(g: Gesture) {
    if (Date.now() - lastDragEnd < 400) return false;
    if (g === 'swipe-left') { cycleEdge(1); return true; }
    if (g === 'swipe-right') { cycleEdge(-1); return true; }
    return false;
  },
  unmount() {
    panel?.remove();
    host?.destroy();
    panel = null; host = null; ctx = null; drag = null; els = {}; readings = []; lastResult = null;
  },
};

void clamp; void lastResult;
export default mod;
