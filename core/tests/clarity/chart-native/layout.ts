// SPDX-License-Identifier: GPL-3.0-only
import { circle1, lineRects, outline, rect, ringRects, text, SANS, type Op } from '../_shared/ops';

/**
 * Native-resolution redraw of Kenzo's 1920x1080 GGXR chart.
 *
 * Coordinates are DEVICE pixels. The chart's 1920x1080 design grid is scaled by s = min(w/1920, h/1080)
 * and centred (so 1920x1200 gets a 60 px margin top/bottom and 3840x1080 a 960 px margin left/right),
 * EXCEPT border stripes, registration marks, corner uniformity boxes and the centre cross, which are anchored
 * to the real screen edges / centre. Line and bar elements are always exactly 1 device pixel wide
 * (fillRect on integer coordinates, no antialiasing). Only the Siemens star, the slanted-edge polygon,
 * text and the logo are antialiased.
 */
export const GREY_CODES = [255, 230, 204, 179, 153, 128, 102, 77, 51, 26, 0] as const;
export const COLOR_CODES = ['#ff0000', '#00ff00', '#0000ff', '#00ffff', '#ff00ff', '#ffff00', '#ffffff'] as const;
export const CONTRAST_CODES = [128, 133, 138, 143, 148, 153, 158, 163, 168, 173] as const;
export const EDGE_RAMP_CODES = [255, 224, 192, 160, 128, 96] as const;
export const BAR_SIZES = [1, 2, 3, 4, 5, 6, 8, 10] as const;

export interface Rect { x: number; y: number; w: number; h: number }

export const hex = (v: number): string => '#' + v.toString(16).padStart(2, '0').repeat(3);

export interface ChartGeometry {
  w: number; h: number; s: number; ox: number; oy: number;
  fg: string; bg: string;
  stripeT: number; stripeL: number;
  grid: Rect;
  greyPatches: Rect[]; colorPatches: Rect[]; contrastBars: Rect[]; edgeRamp: Rect[];
  cornerBoxes: Rect[];
  star: { cx: number; cy: number; r: number };
  logo: Rect;
  cross: { v: Rect; h: Rect; cx: number; cy: number; ringR: number };
  patch: { white: Rect; black: Rect };
}

export function chartGeometry(w: number, h: number, dark: boolean): ChartGeometry {
  const s = Math.max(0.25, Math.min(w / 1920, h / 1080));
  const ox = Math.floor((w - 1920 * s) / 2);
  const oy = Math.floor((h - 1080 * s) / 2);
  const X = (v: number) => ox + Math.round(v * s);
  const Y = (v: number) => oy + Math.round(v * s);
  const S = (v: number) => Math.max(1, Math.round(v * s));
  const R = (x: number, y: number, rw: number, rh: number): Rect => {
    const x0 = X(x), y0 = Y(y);
    return { x: x0, y: y0, w: X(x + rw) - x0, h: Y(y + rh) - y0 };
  };
  const strip = (x: number, y: number, count: number, cw: number, ch: number, codes: readonly number[]) =>
    codes.map((_, i) => R(x + i * cw, y, cw, ch));

  const arm = S(20);
  const tV = h % 2 === 0 ? 2 : 3, tH = w % 2 === 0 ? 2 : 3;
  const vx = Math.floor((w - tH) / 2), hy = Math.floor((h - tV) / 2);
  const bs = S(50), bz = S(70);
  const colW = [175, 175, 175, 175, 175, 175, 180];
  let cx0 = 305;
  const colorPatches = colW.map((cw) => { const r = R(cx0, 925, cw, 110); cx0 += cw; return r; });

  return {
    w, h, s, ox, oy,
    fg: dark ? '#ffffff' : '#000000', bg: dark ? '#000000' : '#ffffff',
    stripeT: S(20), stripeL: S(40),
    grid: R(350, 50, 400, 300),
    greyPatches: strip(305, 800, 11, 130, 110, GREY_CODES),
    colorPatches,
    contrastBars: strip(50, 550, 10, 22, 200, CONTRAST_CODES),
    edgeRamp: strip(1520, 320, 6, 20, 120, EDGE_RAMP_CODES),
    cornerBoxes: [
      { x: bs, y: bs, w: bz, h: bz }, { x: w - bs - bz, y: bs, w: bz, h: bz },
      { x: bs, y: h - bs - bz, w: bz, h: bz }, { x: w - bs - bz, y: h - bs - bz, w: bz, h: bz },
    ],
    star: { cx: X(960), cy: Y(340), r: S(150) },
    logo: R(1650, 600, 150, 150),
    cross: {
      v: { x: vx, y: hy - arm, w: tH, h: 2 * arm + tV },
      h: { x: vx - arm, y: hy, w: 2 * arm + tH, h: tV },
      cx: w / 2, cy: h / 2, ringR: S(10),
    },
    patch: { white: R(50, 130, 220, 200), black: R(50, 340, 220, 200) },
  };
}

export function layoutNative(w: number, h: number, dark: boolean): { ops: Op[]; hud: string } {
  const G = chartGeometry(w, h, dark);
  const { s, ox, oy, fg, bg } = G;
  const X = (v: number) => ox + Math.round(v * s);
  const Y = (v: number) => oy + Math.round(v * s);
  const S = (v: number) => Math.max(1, Math.round(v * s));
  const ops: Op[] = [];
  const BLACK = '#000000', WHITE = '#ffffff';

  ops.push(rect(0, 0, w, h, bg));

  // Border stripes: alternate fg/bg, start with fg at (0,0). Screen-anchored.
  const T = G.stripeT, L = G.stripeL;
  for (let i = 0, x = 0; x < w; i++, x += L) {
    const c = i % 2 === 0 ? fg : bg, len = Math.min(L, w - x);
    ops.push(rect(x, 0, len, T, c), rect(x, h - T, len, T, c));
  }
  for (let i = 0, y = T; y < h - T; i++, y += L) {
    const c = i % 2 === 0 ? fg : bg, len = Math.min(L, h - T - y);
    ops.push(rect(0, y, T, len, c), rect(w - T, y, T, len, c));
  }

  // Registration marks (screen-anchored): dot + four 1 px ticks.
  for (const [cx, cy] of [[S(30), S(30)], [w - 1 - S(30), S(30)], [S(30), h - 1 - S(30)], [w - 1 - S(30), h - 1 - S(30)]]) {
    ops.push(...ringRects(cx + 0.5, cy + 0.5, S(3) + 0.5, 0, fg));
    const a = S(10), b = S(20);
    ops.push(rect(cx - b, cy, a, 1, fg), rect(cx + a + 1, cy, a, 1, fg), rect(cx, cy - b, 1, a, fg), rect(cx, cy + a + 1, 1, a, fg));
  }

  // Corner uniformity boxes (screen-anchored): 50% grey (128,128,128), 1 px outline, white disc.
  for (const b of G.cornerBoxes) {
    ops.push(rect(b.x, b.y, b.w, b.h, '#808080'), ...outline(b.x, b.y, b.w, b.h, fg));
    ops.push(...ringRects(b.x + b.w / 2, b.y + b.h / 2, S(15), 0, WHITE));
  }

  // Keystone grid: 1 px lines every 50 design units, red 1 px diagonals.
  const g = G.grid;
  ops.push(...outline(g.x, g.y, g.w + 1, g.h + 1, fg));
  for (let i = 1; i < 8; i++) ops.push(rect(X(350 + 50 * i), g.y, 1, g.h, fg));
  for (let j = 1; j < 6; j++) ops.push(rect(g.x, Y(50 + 50 * j), g.w, 1, fg));
  ops.push(...lineRects(g.x, g.y, g.x + g.w, g.y + g.h, '#ff0000'), ...lineRects(g.x + g.w, g.y, g.x, g.y + g.h, '#ff0000'));

  // Fullscreen-patch pair: white (stroke black 2 px) and black (stroke white 2 px).
  ops.push(rect(G.patch.white.x, G.patch.white.y, G.patch.white.w, G.patch.white.h, WHITE), ...outline(G.patch.white.x, G.patch.white.y, G.patch.white.w, G.patch.white.h, BLACK, 2));
  ops.push(rect(G.patch.black.x, G.patch.black.y, G.patch.black.w, G.patch.black.h, BLACK), ...outline(G.patch.black.x, G.patch.black.y, G.patch.black.w, G.patch.black.h, WHITE, 2));

  // Contrast sensitivity bars 128..173 step 5.
  G.contrastBars.forEach((r, i) => ops.push(rect(r.x, r.y, r.w, r.h, hex(CONTRAST_CODES[i]))));
  const cb0 = G.contrastBars[0], cbN = G.contrastBars[9];
  ops.push(...outline(cb0.x - 1, cb0.y - 1, cbN.x + cbN.w - cb0.x + 2, cb0.h + 2, fg));

  // Registration target: rings r=20..100 (1 px), 1 px cross lines, centre disc r=5.
  const tcx = X(450), tcy = Y(650);
  for (const r of [20, 40, 60, 80, 100]) ops.push(...circle1(tcx + 0.5, tcy + 0.5, S(r), fg));
  ops.push(rect(X(350), tcy, S(200) + 1, 1, fg), rect(tcx, Y(550), 1, S(200) + 1, fg));
  ops.push(...ringRects(tcx + 0.5, tcy + 0.5, S(5) + 0.5, 0, fg));

  // Pixel-pattern box (replaces the SVG resolution wedges): 1 px H lines, 1 px V lines, 1 px checker, 2 px H lines.
  const pb = { x: X(600), y: Y(550), w: S(200), h: S(200) };
  ops.push(...outline(pb.x, pb.y, pb.w + 1, pb.h + 1, fg));
  const cell = S(80), c0 = S(10), c1 = S(110);
  const tiles: [number, number, number, number, string[]][] = [
    [c0, c0, 1, 2, [fg, bg]], [c1, c0, 2, 1, [fg, bg]],
    [c0, c1, 2, 2, [fg, bg, bg, fg]], [c1, c1, 1, 4, [fg, fg, bg, bg]],
  ];
  for (const [dx, dy, tw, th, px] of tiles) ops.push({ k: 'tile', x: pb.x + dx, y: pb.y + dy, w: cell, h: cell, tw, th, px });

  // Geometric shapes: 2 px square, 2 px circle, 1 px diagonals.
  const sx = X(870), sy = Y(570), sz = S(160), scx = X(950), scy = Y(650);
  ops.push(...outline(sx, sy, sz + 1, sz + 1, fg, 2));
  ops.push(...ringRects(scx + 0.5, scy + 0.5, S(80) + 1, S(80) - 1, fg));
  ops.push(...lineRects(sx, sy, sx + sz, sy + sz, fg), ...lineRects(sx + sz, sy, sx, sy + sz, fg));

  // USAF-1951-style bar groups in exact device pixels: bar width = gap = k px, 3 bars, horizontal then vertical.
  let ux = X(1100);
  const uy = Y(484);
  for (const k of BAR_SIZES) {
    const len = Math.max(16, 8 * k);
    ops.push(text(String(k), ux, uy - 4, 10, fg, SANS));
    for (let i = 0; i < 3; i++) ops.push(rect(ux, uy + 2 * k * i, len, k, fg));
    const vy = uy + 5 * k + 12;
    for (let i = 0; i < 3; i++) ops.push(rect(ux + 2 * k * i, vy, k, len, fg));
    ux += len + 14;
  }

  // ISO-12233-style slanted edges (~5 deg), horizontal edge, vertical edge, grey edge ramp.
  const t1 = { x: X(1350), y: Y(150), w: S(120), h: S(120) };
  ops.push(rect(t1.x, t1.y, t1.w, t1.h, WHITE));
  const dy = 10.47 * s;
  ops.push({ k: 'poly', c: BLACK, pts: [[t1.x, t1.y + dy], [t1.x + t1.w, t1.y], [t1.x + t1.w, t1.y + t1.h], [t1.x, t1.y + t1.h + dy]] });
  ops.push(...outline(t1.x, t1.y, t1.w + 1, t1.h + 1, fg));
  const t2 = { x: X(1520), y: Y(150), w: S(120), h: S(120) };
  ops.push(rect(t2.x, t2.y, t2.w, t2.h, WHITE), rect(t2.x, t2.y + Math.floor(t2.h / 2), t2.w, t2.h - Math.floor(t2.h / 2), BLACK), ...outline(t2.x, t2.y, t2.w + 1, t2.h + 1, fg));
  const t3 = { x: X(1350), y: Y(320), w: S(120), h: S(120) };
  ops.push(rect(t3.x, t3.y, t3.w, t3.h, WHITE), rect(t3.x + Math.floor(t3.w / 2), t3.y, t3.w - Math.floor(t3.w / 2), t3.h, BLACK), ...outline(t3.x, t3.y, t3.w + 1, t3.h + 1, fg));
  G.edgeRamp.forEach((r, i) => ops.push(rect(r.x, r.y, r.w, r.h, hex(EDGE_RAMP_CODES[i]))));

  // Grey and colour patches.
  G.greyPatches.forEach((r, i) => ops.push(rect(r.x, r.y, r.w, r.h, hex(GREY_CODES[i]))));
  G.colorPatches.forEach((r, i) => ops.push(rect(r.x, r.y, r.w, r.h, COLOR_CODES[i])));
  const wp = G.colorPatches[6];
  ops.push(...outline(wp.x, wp.y, wp.w, wp.h, fg));

  // Siemens star (36 spokes), antialiased.
  ops.push({ k: 'star', cx: G.star.cx, cy: G.star.cy, r: G.star.r, spokes: 36, fg, bg, hub: S(5) });

  // Text (device-pixel font sizes, grayscale AA): sizes are NOT scaled, so they test real pixels.
  const tx = X(550);
  ops.push(text("GAMERS' GENERATION", tx, Y(400), 36, fg, SANS, 'center'));
  ops.push(text("GAMERS' GENERATION", tx, Y(450), 24, fg, SANS, 'center'));
  ops.push(text("GAMERS' GENERATION", tx, Y(485), 12, fg, SANS, 'center'));
  ops.push(text('湊﨑 紗夏, 치즈 김밥 주세요.', X(150), Y(850), 10, fg, SANS));
  ops.push(text('君は美しいのだから、何にも邪魔されないで。', X(150), Y(870), 8, fg, SANS));
  ops.push(text(`GGXR native ${w}x${h}`, X(960), Y(785), 14, fg, SANS, 'center'));

  // Logo: the real gg_badge.png (never redrawn).
  ops.push({ k: 'image', id: 'badge', x: G.logo.x, y: G.logo.y, w: G.logo.w, h: G.logo.h });

  // Centre cross + 2 px ring, screen-anchored.
  const c = G.cross;
  ops.push(rect(c.v.x, c.v.y, c.v.w, c.v.h, fg), rect(c.h.x, c.h.y, c.h.w, c.h.h, fg));
  ops.push(...ringRects(c.cx, c.cy, c.ringR + 1, c.ringR - 1, fg));

  return { ops, hud: `Native chart ${w}x${h}  scale ${s.toFixed(3)}  ${dark ? 'dark' : 'light'}` };
}
