// SPDX-License-Identifier: GPL-3.0-only
/**
 * Pure drawing-op model shared by the clarity tests.
 * Layout functions return Op[]; `drawOps` paints them on a canvas, `rasterRects` (testbuf.ts) paints the
 * pixel-exact ones into a plain RGBA buffer so unit tests can assert real pixel values without a DOM.
 *
 * Rules: 'rect' and 'tile' are integer, un-antialiased device-pixel fills (line / bar elements).
 * Only 'star', 'poly', 'text' and 'image' may be antialiased.
 */
export type Op =
  | { k: 'rect'; x: number; y: number; w: number; h: number; c: string }
  | { k: 'tile'; x: number; y: number; w: number; h: number; tw: number; th: number; px: string[] }
  | { k: 'text'; text: string; x: number; y: number; size: number; c: string; font: string; align?: 'left' | 'center' | 'right'; weight?: string; runs?: [string, string][] }
  | { k: 'star'; cx: number; cy: number; r: number; spokes: number; fg: string; bg: string; hub: number }
  | { k: 'poly'; pts: [number, number][]; c: string }
  | { k: 'image'; id: string; x: number; y: number; w: number; h: number };

export const SANS = "'Segoe UI', Arial, Helvetica, sans-serif";
export const SERIF = "Georgia, 'Times New Roman', serif";
export const MONO = "Consolas, 'Courier New', monospace";

export const rect = (x: number, y: number, w: number, h: number, c: string): Op => ({ k: 'rect', x, y, w, h, c });

/** Outline rectangle (4 rects) covering x..x+w-1, y..y+h-1 with line thickness t (default 1 px). */
export function outline(x: number, y: number, w: number, h: number, c: string, t = 1): Op[] {
  return [
    rect(x, y, w, t, c), rect(x, y + h - t, w, t, c),
    rect(x, y + t, t, h - 2 * t, c), rect(x + w - t, y + t, t, h - 2 * t, c),
  ];
}

/**
 * Pixel-exact disc / ring as horizontal spans. cx,cy are in pixel-edge coordinates (may be x.5).
 * A pixel is inside when its centre is within the radius. rInner=0 gives a filled disc.
 */
export function ringRects(cx: number, cy: number, rOuter: number, rInner: number, c: string): Op[] {
  const out: Op[] = [];
  const y0 = Math.ceil(cy - rOuter - 0.5), y1 = Math.floor(cy + rOuter - 0.5);
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    const ao = Math.sqrt(Math.max(0, rOuter * rOuter - dy * dy));
    const xo0 = Math.ceil(cx - ao - 0.5), xo1 = Math.floor(cx + ao - 0.5);
    if (xo1 < xo0) continue;
    if (rInner > 0 && Math.abs(dy) < rInner) {
      const ai = Math.sqrt(rInner * rInner - dy * dy);
      const xi0 = Math.ceil(cx - ai - 0.5), xi1 = Math.floor(cx + ai - 0.5);
      if (xi1 >= xi0) {
        if (xi0 > xo0) out.push(rect(xo0, y, xi0 - xo0, 1, c));
        if (xo1 > xi1) out.push(rect(xi1 + 1, y, xo1 - xi1, 1, c));
        continue;
      }
    }
    out.push(rect(xo0, y, xo1 - xo0 + 1, 1, c));
  }
  return out;
}

/** 1 px wide circle outline of nominal radius r (pixel-edge centre). */
export const circle1 = (cx: number, cy: number, r: number, c: string): Op[] =>
  ringRects(cx, cy, r + 0.5, Math.max(0, r - 0.5), c);

/** Bresenham line, 1 px wide, merged into runs along the major axis, clipped to 0..w x 0..h. */
export function lineRects(x0: number, y0: number, x1: number, y1: number, c: string, clip?: { w: number; h: number }): Op[] {
  const out: Op[] = [];
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  const horizontal = dx >= dy;
  let err = dx - dy;
  let x = x0, y = y0;
  let sxr = x, syr = y, ex = x, ey = y;
  const flush = () => {
    const rx = Math.min(sxr, ex), ry = Math.min(syr, ey);
    pushClipped(out, rx, ry, Math.abs(ex - sxr) + 1, Math.abs(ey - syr) + 1, c, clip);
  };
  for (;;) {
    ex = x; ey = y;
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    let nx = x, ny = y;
    if (e2 > -dy) { err -= dy; nx += sx; }
    if (e2 < dx) { err += dx; ny += sy; }
    const minorStep = horizontal ? ny !== y : nx !== x;
    if (minorStep) { flush(); x = nx; y = ny; sxr = x; syr = y; ex = x; ey = y; }
    else { x = nx; y = ny; }
  }
  flush();
  return out;
}

function pushClipped(out: Op[], x: number, y: number, w: number, h: number, c: string, clip?: { w: number; h: number }): void {
  if (clip) {
    const x0 = Math.max(0, x), y0 = Math.max(0, y);
    const x1 = Math.min(clip.w, x + w), y1 = Math.min(clip.h, y + h);
    if (x1 <= x0 || y1 <= y0) return;
    out.push(rect(x0, y0, x1 - x0, y1 - y0, c));
  } else out.push(rect(x, y, w, h, c));
}

export const text = (
  t: string, x: number, y: number, size: number, c: string, font = SANS,
  align: 'left' | 'center' | 'right' = 'left', weight?: string,
): Op => ({ k: 'text', text: t, x, y, size, c, font, align, weight });

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface Layer { canvas: CanvasImageSource; ctx: Ctx2D }

export interface DrawOptions {
  images?: Record<string, CanvasImageSource>;
  /** Creates a transparent canvas (alpha:true) so text gets grayscale, not LCD, antialiasing. */
  makeLayer?: (w: number, h: number) => Layer | null;
}

function pixelPattern(g: Ctx2D, op: Extract<Op, { k: 'tile' }>, makeLayer: DrawOptions['makeLayer']): CanvasPattern | null {
  const layer = makeLayer?.(op.tw, op.th);
  if (!layer) return null;
  const id = layer.ctx.createImageData(op.tw, op.th);
  for (let i = 0; i < op.px.length; i++) {
    const v = parseInt(op.px[i].slice(1), 16);
    id.data[i * 4] = (v >> 16) & 255; id.data[i * 4 + 1] = (v >> 8) & 255; id.data[i * 4 + 2] = v & 255; id.data[i * 4 + 3] = 255;
  }
  layer.ctx.putImageData(id, 0, 0);
  return g.createPattern(layer.canvas, 'repeat');
}

/** Paint ops in order; all text is drawn last on a transparent layer (grayscale AA). */
export function drawOps(g: Ctx2D, ops: Op[], w: number, h: number, opt: DrawOptions = {}): void {
  g.imageSmoothingEnabled = false;
  g.setTransform(1, 0, 0, 1, 0, 0);
  for (const op of ops) {
    if (op.k === 'rect') { g.fillStyle = op.c; g.fillRect(op.x, op.y, op.w, op.h); }
    else if (op.k === 'tile') {
      const pat = pixelPattern(g, op, opt.makeLayer);
      if (pat) {
        g.save();
        g.translate(op.x, op.y);
        g.fillStyle = pat;
        g.fillRect(0, 0, op.w, op.h);
        g.restore();
      }
    } else if (op.k === 'poly') {
      g.fillStyle = op.c; g.beginPath();
      op.pts.forEach(([px, py], i) => (i ? g.lineTo(px, py) : g.moveTo(px, py)));
      g.closePath(); g.fill();
    } else if (op.k === 'star') {
      g.fillStyle = op.bg; g.beginPath(); g.arc(op.cx, op.cy, op.r, 0, Math.PI * 2); g.fill();
      g.fillStyle = op.fg;
      const step = (Math.PI * 2) / op.spokes;
      for (let i = 0; i < op.spokes; i++) {
        const a0 = -Math.PI / 2 + i * step, a1 = a0 + step / 2;
        g.beginPath(); g.moveTo(op.cx, op.cy); g.arc(op.cx, op.cy, op.r, a0, a1); g.closePath(); g.fill();
      }
      if (op.hub > 0) { g.beginPath(); g.arc(op.cx, op.cy, op.hub, 0, Math.PI * 2); g.fill(); }
    } else if (op.k === 'image') {
      const img = opt.images?.[op.id];
      if (img) {
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, op.x, op.y, op.w, op.h);
        g.imageSmoothingEnabled = false;
      }
    }
  }
  const texts = ops.filter((o): o is Extract<Op, { k: 'text' }> => o.k === 'text');
  if (texts.length === 0) return;
  const layer = opt.makeLayer?.(w, h) ?? null;
  const tg: Ctx2D = layer ? layer.ctx : g;
  if (layer) tg.clearRect(0, 0, w, h);
  tg.textBaseline = 'alphabetic';
  for (const t of texts) {
    tg.font = `${t.weight ? t.weight + ' ' : ''}${t.size}px ${t.font}`;
    tg.fillStyle = t.c;
    tg.textAlign = t.align ?? 'left';
    if (t.runs) {
      tg.textAlign = 'left';
      let rx = t.x;
      for (const [part, col] of t.runs) { tg.fillStyle = col; tg.fillText(part, rx, t.y); rx += tg.measureText(part).width; }
    } else tg.fillText(t.text, t.x, t.y);
  }
  if (layer) { g.imageSmoothingEnabled = false; g.drawImage(layer.canvas, 0, 0); }
}

/** Multi-colour single-line text (syntax highlighting); `runs` are [text, colour] pieces drawn left to right. */
export const runsText = (runs: [string, string][], x: number, y: number, size: number, font = MONO): Op =>
  ({ k: 'text', text: runs.map((r) => r[0]).join(''), x, y, size, c: runs[0]?.[1] ?? '#000000', font, align: 'left', runs });
