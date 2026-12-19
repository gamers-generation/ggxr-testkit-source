// SPDX-License-Identifier: GPL-3.0-only
import { MONO, SANS, SERIF, rect, runsText, text, type Op } from '../_shared/ops';

export const VIEW_NAMES = ['Font specimen (light)', 'Font specimen (dark)', 'Desktop mock: code editor', 'Desktop mock: spreadsheet', 'Desktop mock: web article'] as const;
export const FONT_SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24] as const;
export const FAMILIES: { label: string; css: string }[] = [
  { label: 'SANS-SERIF (Segoe UI / Arial)', css: SANS },
  { label: 'SERIF (Georgia / Times New Roman)', css: SERIF },
  { label: 'MONOSPACE (Consolas / Courier New)', css: MONO },
];

export interface Palette {
  bg: string; fg: string; dim: string; line: string; panel: string; accent: string; kw: string; str: string; num: string; com: string; link: string; sel: string;
}
/** Exact sRGB codes of the mock palettes (also documented in the manifest). */
export const LIGHT: Palette = { bg: '#ffffff', fg: '#000000', dim: '#595959', line: '#d0d0d0', panel: '#f0f0f0', accent: '#1a3d6d', kw: '#a31515', str: '#0b6b2f', num: '#0b3fa8', com: '#6a6a6a', link: '#0645ad', sel: '#cfe3ff' };
export const DARK: Palette = { bg: '#000000', fg: '#ffffff', dim: '#a6a6a6', line: '#3a3a3a', panel: '#141414', accent: '#2f6fd1', kw: '#ff8f70', str: '#7ee08f', num: '#7fb4ff', com: '#8a8a8a', link: '#8ab4ff', sel: '#1d3a63' };

/** Column boxes for the specimen: three equal columns with 24 px margins. */
export function columnBoxes(w: number): { x: number; w: number }[] {
  const colW = Math.floor(w / 3);
  return FAMILIES.map((_, i) => ({ x: i * colW + 24, w: colW - 48 }));
}

/** Worst-case glyph advance as a fraction of the font size (bold mono / sans with digits). */
export const MAX_ADVANCE = 0.64;

/** Truncate `s` so that its worst-case width at `size` px fits in `maxW` px. */
export function fitText(s: string, size: number, maxW: number): string {
  const n = Math.max(1, Math.floor(maxW / (size * MAX_ADVANCE)));
  return s.length <= n ? s : s.slice(0, n).trimEnd();
}

export function fontSpecimen(w: number, h: number, dark: boolean): Op[] {
  const P = dark ? DARK : LIGHT;
  const ops: Op[] = [rect(0, 0, w, h, P.bg)];
  const boxes = columnBoxes(w);
  FAMILIES.forEach((f, ci) => {
    const x = boxes[ci].x, bw = boxes[ci].w;
    ops.push(text(f.label, x, 28, 14, P.fg, SANS, 'left', 'bold'));
    ops.push(rect(x, 36, bw, 1, P.line));
    let y = 64;
    for (const weight of [undefined, 'bold'] as const) {
      for (const s of FONT_SIZES) {
        ops.push(text(fitText(`${s}px  The quick brown fox jumps over the lazy dog 0123456789`, s, bw), x, y, s, P.fg, f.css, 'left', weight));
        y += Math.round(s * 1.45) + 4;
      }
      y += 14;
    }
    ops.push(text(fitText('Small grey text (#a6a6a6 / #595959 depending on theme)', 12, bw), x, y, 12, P.dim, f.css));
    ops.push(text(fitText('il1I| O0o rn m  {}[]()<>  .,;:!?  "\'`  @#$%&*', 14, bw), x, y + 20, 14, P.fg, f.css));
    ops.push(text(fitText('Grayscale antialiasing only (no subpixel / ClearType colour fringes).', 12, bw), x, y + 40, 12, P.dim, f.css));
  });
  return ops;
}

const KEYWORDS = new Set(['export', 'function', 'const', 'let', 'return', 'if', 'else', 'for', 'of', 'type', 'interface', 'import', 'from', 'new']);

/** Tiny tokenizer for the code mock: comments, strings, numbers, keywords, rest. */
export function tokenize(line: string, P: Palette): [string, string][] {
  const out: [string, string][] = [];
  const re = /(\/\/.*$)|("[^"]*"|'[^']*'|`[^`]*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)|(\s+|.)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    if (m[1]) out.push([m[1], P.com]);
    else if (m[2]) out.push([m[2], P.str]);
    else if (m[3]) out.push([m[3], P.num]);
    else if (m[4]) out.push([m[4], KEYWORDS.has(m[4]) ? P.kw : P.fg]);
    else out.push([m[5], P.fg]);
  }
  return out;
}

export const CODE_LINES = [
  '// Pixel pitch helper for a head-worn display.',
  'import { fov } from "./optics";',
  '',
  'export interface Panel {',
  '  width: number;   // device pixels',
  '  height: number;',
  '  hz: 60 | 90 | 120;',
  '}',
  '',
  'export function pixelsPerDegree(p: Panel, fovDeg: number): number {',
  '  const ppd = p.width / fovDeg;',
  '  if (ppd < 20) {',
  '    return Math.round(ppd * 10) / 10; // visibly pixelated',
  '  }',
  '  return Math.floor(ppd);',
  '}',
  '',
  'const glasses: Panel[] = [',
  '  { width: 1920, height: 1080, hz: 120 },',
  '  { width: 3840, height: 1080, hz: 60 },',
  '];',
  '',
  'for (const g of glasses) {',
  '  const label = `${g.width}x${g.height}`;',
  '  console.log(label, pixelsPerDegree(g, 46.5), "ppd");',
  '}',
  '',
] as const;

export function codeMock(w: number, h: number, dark: boolean): Op[] {
  const P = dark ? DARK : LIGHT;
  const ops: Op[] = [rect(0, 0, w, h, P.bg)];
  // tab bar
  ops.push(rect(0, 0, w, 30, P.panel), rect(0, 30, w, 1, P.line));
  ops.push(rect(0, 0, 150, 30, P.bg), rect(0, 0, 150, 2, P.accent));
  ops.push(text('optics.ts', 14, 20, 13, P.fg, SANS), text('README.md', 166, 20, 13, P.dim, SANS));
  // gutter
  ops.push(rect(0, 31, 56, h - 31 - 22, P.panel), rect(56, 31, 1, h - 31 - 22, P.line));
  const lh = 20;
  const rows = Math.max(0, Math.floor((h - 31 - 22) / lh));
  for (let r = 0; r < rows; r++) {
    const y = 31 + r * lh + 15;
    if (r === 11) ops.push(rect(57, 31 + r * lh, w - 57, lh, P.sel));
    ops.push(text(String(r + 1), 46, y, 13, P.dim, MONO, 'right'));
    const line = CODE_LINES[r % CODE_LINES.length];
    if (line) ops.push(runsText(tokenize(line, P), 68, y, 14, MONO));
  }
  // status bar
  ops.push(rect(0, h - 22, w, 22, P.accent));
  ops.push(text('Ln 12, Col 18   Spaces: 2   UTF-8   TypeScript', 12, h - 7, 12, '#ffffff', SANS));
  return ops;
}

/** Deterministic pseudo data for the spreadsheet. */
export function cellValue(r: number, c: number): { t: string; right: boolean } {
  if (r === 0) return { t: ['Model', 'Panel', 'Hz', 'FOV', 'Nits', 'Weight g', 'Price $', 'Score'][c % 8], right: false };
  const seed = (r * 2654435761 + c * 40503) >>> 0;
  if (c % 8 === 0) return { t: `Item ${String.fromCharCode(65 + (r % 26))}${(seed % 90) + 10}`, right: false };
  if (c % 8 === 1) return { t: ['Micro-OLED', 'LCoS', 'Fast-LCD'][seed % 3], right: false };
  if (c % 8 === 2) return { t: String([60, 90, 120][seed % 3]), right: true };
  if (c % 8 === 3) return { t: `${(seed % 250) / 10 + 30}°`, right: true };
  if (c % 8 === 4) return { t: String(((seed >> 3) % 90) * 10 + 100), right: true };
  if (c % 8 === 5) return { t: String(70 + (seed % 90)), right: true };
  if (c % 8 === 6) return { t: ((seed % 60000) / 100 + 199).toFixed(2), right: true };
  return { t: ((seed % 400) / 10 + 60).toFixed(1), right: true };
}

export function sheetMock(w: number, h: number, dark: boolean): Op[] {
  const P = dark ? DARK : LIGHT;
  const ops: Op[] = [rect(0, 0, w, h, P.bg)];
  const top = 54, rowH = 22, rhW = 44, colW = 110;
  ops.push(rect(0, 0, w, top - 24, P.panel), text('fx', 12, 20, 13, P.dim, SANS, 'left', 'italic'), text('=SUM(F2:F9)', 44, 20, 13, P.fg, MONO));
  ops.push(rect(0, top - 24, w, 24, P.panel), rect(0, top - 1, w, 1, P.line));
  const cols = Math.ceil((w - rhW) / colW), rows = Math.floor((h - top) / rowH);
  for (let c = 0; c < cols; c++) {
    const x = rhW + c * colW;
    ops.push(text(String.fromCharCode(65 + (c % 26)), x + colW / 2, top - 8, 12, P.dim, SANS, 'center'));
    ops.push(rect(x, top - 24, 1, 24, P.line));
  }
  ops.push(rect(0, top, rhW, h - top, P.panel));
  for (let r = 0; r < rows; r++) {
    const y = top + r * rowH;
    ops.push(rect(0, y + rowH - 1, w, 1, P.line));
    ops.push(text(String(r + 1), rhW - 8, y + 15, 12, P.dim, SANS, 'right'));
    for (let c = 0; c < cols; c++) {
      const v = cellValue(r, c);
      const x = rhW + c * colW;
      if (r === 0) ops.push(rect(x, y, colW, rowH - 1, P.panel));
      ops.push(text(v.t, v.right ? x + colW - 8 : x + 8, y + 15, 12, P.fg, SANS, v.right ? 'right' : 'left', r === 0 ? 'bold' : undefined));
    }
  }
  for (let c = 0; c <= cols; c++) ops.push(rect(rhW + c * colW - 1 + (c === 0 ? 1 : 0), top, 1, h - top, P.line));
  ops.push(rect(rhW + 5 * colW, top + 4 * rowH - 1, colW, 2, P.accent), rect(rhW + 5 * colW, top + 5 * rowH - 1, colW, 2, P.accent));
  return ops;
}

export const ARTICLE = [
  ['p', 'A display can look sharp in the centre and still smear toward the corners. The only way to know is to look at small, high contrast detail in every part of the image, at the real pixel size the panel was built for.'],
  ['p', 'This sample page is drawn procedurally at 16 px so that body text, headings, links and captions can be judged the way they appear in everyday browsing. Look for colour fringes around the letters, uneven stroke weight and thin horizontal strokes that fade out.'],
  ['h', 'What to look for'],
  ['p', 'Serifs on small type should stay attached to the stem. Counters of the letters e, a and s should stay open. A tilde and a comma must stay different at 12 px.'],
  ['q', 'If you can read the footnote at 9 px without leaning in, the optics are doing their job.'],
  ['p', 'Links such as the display settings page or the support forum should be clearly blue and the underline should be exactly one pixel thick.'],
] as const;

/** Greedy word wrap using a rough average glyph width (only used to place lines, not for exactness). */
export function wrap(s: string, maxChars: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const word of s.split(' ')) {
    if ((cur + ' ' + word).trim().length > maxChars) { out.push(cur); cur = word; } else cur = (cur + ' ' + word).trim();
  }
  if (cur) out.push(cur);
  return out;
}

export function webMock(w: number, h: number, dark: boolean): Op[] {
  const P = dark ? DARK : LIGHT;
  const ops: Op[] = [rect(0, 0, w, h, P.bg)];
  ops.push(rect(0, 0, w, 56, P.accent));
  ['Home', 'Reviews', 'Guides', 'Forum', 'About'].forEach((t, i) => ops.push(text(t, 28 + i * 96, 34, 15, '#ffffff', SANS)));
  const colW = Math.min(760, w - 360);
  const x = Math.max(24, Math.floor((w - colW) / 2) - 100);
  let y = 112;
  ops.push(text('Why sharp text matters on glasses', x, y, 32, P.fg, SERIF, 'left', 'bold'));
  y += 28;
  ops.push(text("Gamers' Generation  · 12 min read  · Updated today", x, y, 13, P.dim, SANS));
  y += 18;
  ops.push(rect(x, y, colW, 1, P.line));
  y += 34;
  let i = 0;
  while (y < h - 30) {
    const [kind, body] = ARTICLE[i % ARTICLE.length];
    i++;
    if (kind === 'h') { ops.push(text(body, x, y, 22, P.fg, SANS, 'left', 'bold')); y += 36; continue; }
    if (kind === 'q') {
      const lines = wrap(body, Math.floor((colW - 40) / 8.2));
      ops.push(rect(x, y - 16, 4, lines.length * 26 + 4, P.accent));
      lines.forEach((l, k) => ops.push(text(l, x + 20, y + k * 26, 16, P.dim, SERIF, 'left', 'italic')));
      y += lines.length * 26 + 22; continue;
    }
    const lines = wrap(body, Math.floor(colW / 8.1));
    lines.forEach((l, k) => ops.push(text(l, x, y + k * 26, 16, body.includes('Links') && k === 0 ? P.link : P.fg, SANS)));
    y += lines.length * 26 + 18;
  }
  // sidebar
  const sx = x + colW + 48;
  ops.push(rect(sx - 24, 88, 1, h - 88, P.line));
  ops.push(text('Related', sx, 112, 18, P.fg, SANS, 'left', 'bold'));
  ['Birdbath vs waveguide', 'Reading the PPD number', 'Why 120 Hz matters', 'Brightness in nits', 'Setting up dimming'].forEach((t, k) => {
    ops.push(text(t, sx, 144 + k * 28, 14, P.link, SANS));
    ops.push(rect(sx, 144 + k * 28 + 3, Math.round(t.length * 6.6), 1, P.link));
  });
  ops.push(text('Footnote at 9 px: sizes are device pixels.', sx, h - 24, 9, P.dim, SANS));
  return ops;
}

export function layoutText(w: number, h: number, view: number, mockDark: boolean): { ops: Op[]; hud: string } {
  const name = VIEW_NAMES[view];
  let ops: Op[];
  if (view === 0) ops = fontSpecimen(w, h, false);
  else if (view === 1) ops = fontSpecimen(w, h, true);
  else if (view === 2) ops = codeMock(w, h, mockDark);
  else if (view === 3) ops = sheetMock(w, h, mockDark);
  else ops = webMock(w, h, mockDark);
  return { ops, hud: `${view + 1}/${VIEW_NAMES.length}  ${name}${view >= 2 ? (mockDark ? ' (dark)' : ' (light)') : ''}  [←/→/Space or swipe]` };
}
