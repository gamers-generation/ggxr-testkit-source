// SPDX-License-Identifier: GPL-3.0-only
// Inline icons. Path data is copied from Lucide (https://lucide.dev, ISC licence). 24x24 viewBox, drawn at 16 px,
// stroke 1.5, stroke currentColor, fill none (the filled star sets fill currentColor). No network, no icon font.

const NS = 'http://www.w3.org/2000/svg';

export type IconName =
  | 'house' | 'star' | 'info' | 'zap' | 'chevron-down' | 'chevron-right' | 'chevron-left' | 'x' | 'plus'
  | 'check' | 'arrow-up' | 'arrow-down' | 'play' | 'loader' | 'triangle-alert' | 'gamepad'
  | 'arrow-left-right' | 'download' | 'refresh-cw' | 'shield-check' | 'trash-2' | 'folder-open';

type Part = readonly [tag: 'path' | 'circle' | 'line' | 'polygon', attrs: Readonly<Record<string, string>>];

const P = (d: string): Part => ['path', { d }];

export const ICONS: Record<IconName, readonly Part[]> = {
  house: [P('M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8'), P('M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z')],
  star: [P('M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z')],
  info: [['circle', { cx: '12', cy: '12', r: '10' }], P('M12 16v-4'), P('M12 8h.01')],
  zap: [P('M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z')],
  'chevron-down': [P('m6 9 6 6 6-6')],
  'chevron-right': [P('m9 18 6-6-6-6')],
  'chevron-left': [P('m15 18-6-6 6-6')],
  x: [P('M18 6 6 18'), P('m6 6 12 12')],
  plus: [P('M5 12h14'), P('M12 5v14')],
  check: [P('M20 6 9 17l-5-5')],
  'arrow-up': [P('m5 12 7-7 7 7'), P('M12 19V5')],
  'arrow-down': [P('M12 5v14'), P('m19 12-7 7-7-7')],
  play: [['polygon', { points: '6 3 20 12 6 21 6 3' }]],
  loader: [P('M21 12a9 9 0 1 1-6.219-8.56')],
  'triangle-alert': [P('m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3'), P('M12 9v4'), P('M12 17h.01')],
  'arrow-left-right': [P('M8 3 4 7l4 4'), P('M4 7h16'), P('m16 21 4-4-4-4'), P('M20 17H4')],
  download: [P('M12 15V3'), P('M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4'), P('m7 10 5 5 5-5')],
  'refresh-cw': [P('M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8'), P('M21 3v5h-5'), P('M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16'), P('M8 16H3v5')],
  'shield-check': [P('M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z'), P('m9 12 2 2 4-4')],
  'trash-2': [P('M3 6h18'), P('M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6'), P('M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2'), ['line', { x1: '10', x2: '10', y1: '11', y2: '17' }], ['line', { x1: '14', x2: '14', y1: '11', y2: '17' }]],
  'folder-open': [P('m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2')],
  gamepad: [
    ['line', { x1: '6', x2: '10', y1: '11', y2: '11' }], ['line', { x1: '8', x2: '8', y1: '9', y2: '13' }],
    ['line', { x1: '15', x2: '15.01', y1: '12', y2: '12' }], ['line', { x1: '18', x2: '18.01', y1: '10', y2: '10' }],
    P('M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z'),
  ],
};

/** An inline SVG icon element. `filled` fills the shape with currentColor (pinned star). */
export function icon(name: IconName, opts: { filled?: boolean; size?: number } = {}): SVGSVGElement {
  const size = opts.size ?? 16;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', opts.filled ? 'currentColor' : 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('icon');
  for (const [tag, attrs] of ICONS[name]) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

/** Replace every <span data-icon="name"> under `root` with the icon (static markup in panel.html). */
export function hydrateIcons(root: ParentNode = document): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    el.replaceChildren(icon(el.dataset.icon as IconName));
    el.removeAttribute('data-icon');
    el.classList.add('ico');
  }
}
