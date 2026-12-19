// SPDX-License-Identifier: GPL-3.0-only
// Scorecard graphic (P4): a device summary, or A against B, drawn to a canvas as a transparent PNG for the video editor.
// The GG badge is the real PNG (core/assets/brand), never drawn by hand. It already ships in the public report
// (quickreport.ts), and scripts/flavor.cjs + the marker list does not include it, so it is used in both flavours.
import type { GgxrApi } from '../../app/shared';
import badgeSmall from '../assets/brand/gg_badge_small.png?inline';
import { CLASS_LABEL } from './scorecard';
import { compareSubjects, powerNotesOf, type CompareRow, type Subject } from './compare';

export type GraphicSize = 'hd' | 'uhd';
export const GRAPHIC_PX: Record<GraphicSize, { w: number; h: number }> = { hd: { w: 1920, h: 1080 }, uhd: { w: 3840, h: 2160 } };

export interface GraphicModel {
  title: string;
  /** Second line under the title (the day, the tag). */
  subtitle: string;
  /** Column heads; colB is absent for a single-device summary. */
  colA: string;
  colB?: string;
  rows: CompareRow[];
  /** Date the graphic was made, YYYY-MM-DD. */
  madeOn: string;
  /** Lines above the footer that must travel with the values (estimated power); absent or empty when there are none. */
  notes?: string[];
}

const todayText = (d = new Date()): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayText = (s: Subject): string => (s.day ? `${s.day}${s.tag ? `, ${s.tag}` : ''}` : s.tag ? `All runs, ${s.tag}` : 'All runs');

const withNotes = (notes: string[]): { notes?: string[] } => (notes.length ? { notes } : {});

/** Summary of one device (and day). Rows without a value are dropped; notes never appear. */
export function singleModel(s: Subject, now = new Date()): GraphicModel {
  return { title: s.name, subtitle: dayText(s), colA: 'Result', rows: compareSubjects(s).filter((r) => r.hasA), madeOn: todayText(now), ...withNotes(powerNotesOf(s)) };
}

/** A against B. */
export function compareModel(a: Subject, b: Subject, now = new Date()): GraphicModel {
  const same = a.key === b.key;
  return {
    title: same ? a.name : `${a.name} vs ${b.name}`,
    subtitle: same || dayText(a) !== dayText(b) ? `${dayText(a)} vs ${dayText(b)}` : dayText(a),
    colA: same ? dayText(a) : a.name,
    colB: same ? dayText(b) : b.name,
    rows: compareSubjects(a, b),
    madeOn: todayText(now),
    ...withNotes(powerNotesOf(a, b)),
  };
}

export function graphicFileName(m: GraphicModel, size: GraphicSize): string {
  const stem = `${m.title} ${m.subtitle}`.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 90) || 'scorecard';
  return `GGXR ${stem} ${GRAPHIC_PX[size].w}x${GRAPHIC_PX[size].h}.png`;
}

// ---- layout (in 1920x1080 units; scaled for 4K) ----------------------------------------------------------------------

const C = {
  panel: 'rgba(0, 0, 0, 0.88)',
  accent: '#283e98',
  ink: '#8a9cf0',
  text: '#ffffff',
  text2: '#c4c8d0',
  muted: '#8b909a',
  ok: '#5cbf8a',
  bad: '#e06c6c',
  est: '#d9a441',
  hair: 'rgba(255, 255, 255, 0.12)',
};
const UI = '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';
const MONO = '"Cascadia Mono", Consolas, ui-monospace, monospace';

export interface GraphicLayout {
  panel: { x: number; y: number; w: number; h: number };
  rowH: number;
  /** x positions: label left edge; numeric columns right edges; tag right edge. */
  labelX: number;
  aRight: number;
  bRight: number;
  diffRight: number;
  verdictX: number;
  tagRight: number;
  headH: number;
}

/** Height of one note line above the footer. */
const NOTE_H = 26;

/** Pure layout, so it can be tested: panel size and row height from the number of rows. */
export function layoutOf(m: GraphicModel): GraphicLayout {
  const compare = m.colB !== undefined;
  const w = compare ? 1500 : 1060;
  const headH = 150;
  const colHead = 46;
  const foot = 56 + (m.notes?.length ?? 0) * NOTE_H;
  const maxH = 1080 - 80;
  const n = Math.max(1, m.rows.length);
  const rowH = Math.max(30, Math.min(52, Math.floor((maxH - headH - colHead - foot) / n)));
  const h = headH + colHead + n * rowH + foot;
  const x = 80;
  const y = Math.round((1080 - h) / 2);
  const right = x + w - 40;
  return compare
    ? { panel: { x, y, w, h }, rowH, headH, labelX: x + 40, aRight: x + 640, bRight: x + 860, diffRight: x + 1060, verdictX: x + 1100, tagRight: right }
    : { panel: { x, y, w, h }, rowH, headH, labelX: x + 40, aRight: x + 700, bRight: x + 700, diffRight: x + 700, verdictX: x + 700, tagRight: right };
}

function fit(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  return `${t}…`;
}

/** Writes one line, made smaller when it would not fit (values and notes are never cut off). */
function textFit(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number, weight: number, size: number, family: string): void {
  ctx.font = `${weight} ${size}px ${family}`;
  const w = ctx.measureText(text).width;
  if (w > maxW) ctx.font = `${weight} ${Math.floor(size * (maxW / w) * 10) / 10}px ${family}`;
  ctx.fillText(text, x, y);
}

/** Draws the graphic. `logo` is the real badge image (omit to leave it out). The canvas must be GRAPHIC_PX[size]. */
export function drawGraphic(ctx: CanvasRenderingContext2D, m: GraphicModel, size: GraphicSize, logo?: CanvasImageSource): void {
  const px = GRAPHIC_PX[size];
  const k = px.w / 1920;
  ctx.clearRect(0, 0, px.w, px.h);
  ctx.save();
  ctx.scale(k, k);
  const L = layoutOf(m);
  const compare = m.colB !== undefined;
  const { x, y, w, h } = L.panel;

  // panel + accent edge
  ctx.fillStyle = C.panel;
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 14); ctx.fill();
  ctx.save();
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 14); ctx.clip();
  ctx.fillStyle = C.accent;
  ctx.fillRect(x, y, 8, h);
  ctx.restore();

  // header
  const logoSize = 88;
  let tx = L.labelX;
  if (logo) { ctx.drawImage(logo, x + 40, y + 28, logoSize, logoSize); tx = x + 40 + logoSize + 24; }
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = C.text;
  ctx.font = `600 38px ${UI}`;
  ctx.fillText(fit(ctx, m.title, L.tagRight - tx - 160), tx, y + 66);
  ctx.fillStyle = C.ink;
  ctx.font = `400 24px ${UI}`;
  ctx.fillText(fit(ctx, m.subtitle, L.tagRight - tx - 160), tx, y + 104);
  ctx.textAlign = 'right';
  ctx.fillStyle = C.muted;
  ctx.font = `400 20px ${UI}`;
  ctx.fillText('GGXR Test Kit', L.tagRight, y + 50);

  // column heads
  const headY = y + L.headH;
  ctx.fillStyle = C.hair;
  ctx.fillRect(x + 40, headY, w - 80, 1);
  ctx.font = `400 20px ${UI}`;
  ctx.fillStyle = C.muted;
  ctx.textAlign = 'left';
  ctx.fillText('Test', L.labelX, headY + 32);
  ctx.textAlign = 'right';
  if (compare) {
    ctx.fillText(fit(ctx, m.colA, 200), L.aRight, headY + 32);
    ctx.fillText(fit(ctx, m.colB ?? '', 200), L.bRight, headY + 32);
    ctx.fillText('Difference', L.diffRight, headY + 32);
    ctx.textAlign = 'left';
    ctx.fillText('B is', L.verdictX, headY + 32);
    ctx.textAlign = 'right';
  } else ctx.fillText(m.colA, L.aRight, headY + 32);
  ctx.fillText('Value type', L.tagRight, headY + 32);

  // rows
  const fs = Math.round(L.rowH * 0.48);
  let ry = headY + 46;
  if (m.rows.length === 0) {
    ctx.textAlign = 'left';
    ctx.fillStyle = C.muted;
    ctx.font = `400 ${fs}px ${UI}`;
    ctx.fillText('No results yet', L.labelX, ry + L.rowH * 0.68);
  }
  for (const r of m.rows) {
    const base = ry + L.rowH * 0.68;
    ctx.fillStyle = C.hair;
    ctx.fillRect(x + 40, ry + L.rowH - 1, w - 80, 1);
    ctx.textAlign = 'left';
    ctx.fillStyle = C.text2;
    ctx.font = `400 ${fs}px ${UI}`;
    ctx.fillText(fit(ctx, r.label, L.aRight - L.labelX - (compare ? 300 : 260)), L.labelX, base);
    ctx.textAlign = 'right';
    ctx.fillStyle = C.text;
    textFit(ctx, r.aText, L.aRight, base, compare ? 280 : 300, 500, fs, MONO);
    if (compare) {
      textFit(ctx, r.bText, L.bRight, base, 200, 500, fs, MONO);
      ctx.fillStyle = C.text2;
      textFit(ctx, r.diffText, L.diffRight, base, 180, 500, fs, MONO);
      if (r.verdict) {
        ctx.textAlign = 'left';
        ctx.font = `600 ${Math.round(fs * 0.9)}px ${UI}`;
        ctx.fillStyle = r.verdict === 'better' ? C.ok : r.verdict === 'worse' ? C.bad : C.muted;
        ctx.fillText(r.verdict, L.verdictX, base);
      }
    }
    ctx.textAlign = 'right';
    ctx.font = `400 ${Math.round(fs * 0.8)}px ${UI}`;
    ctx.fillStyle = r.cls === 'measured' ? C.ink : r.cls === 'estimated' ? C.est : C.muted;
    ctx.fillText(CLASS_LABEL[r.cls], L.tagRight, base);
    ry += L.rowH;
  }

  // footer
  ctx.textAlign = 'left';
  ctx.fillStyle = C.muted;
  ctx.font = `400 18px ${UI}`;
  const estimated = m.rows.some((r) => r.cls === 'estimated');
  ctx.fillText(`Measured: timing or instrument. Observed: judged by eye.${estimated ? ' Estimated: worked out from sensors.' : ''}`, L.labelX, y + h - 22);
  (m.notes ?? []).forEach((n, i, all) => textFit(ctx, n, L.labelX, y + h - 22 - (all.length - i) * NOTE_H, w - 80, 400, 18, UI));
  ctx.font = `400 18px ${UI}`;
  ctx.textAlign = 'right';
  ctx.fillText(m.madeOn, L.tagRight, y + h - 22);
  ctx.restore();
}

function loadImage(src: string): Promise<HTMLImageElement | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(undefined);
    img.src = src;
  });
}

/** Renders the model to a PNG (base64, no data: prefix). */
export async function renderGraphicPng(m: GraphicModel, size: GraphicSize): Promise<string> {
  const px = GRAPHIC_PX[size];
  const canvas = document.createElement('canvas');
  canvas.width = px.w;
  canvas.height = px.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas available');
  const logo = await loadImage(badgeSmall);
  drawGraphic(ctx, m, size, logo);
  return canvas.toDataURL('image/png').split(',')[1] ?? '';
}

/** Renders and saves through the shell's save dialog. Resolves to the saved path, or null when cancelled. */
export async function exportGraphic(api: Pick<GgxrApi, 'saveImage'>, m: GraphicModel, size: GraphicSize): Promise<string | null> {
  return api.saveImage(graphicFileName(m, size), await renderGraphicPng(m, size));
}
