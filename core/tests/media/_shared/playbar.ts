// SPDX-License-Identifier: GPL-3.0-only
// The players' playback bar: title, position / length and progress, shown for 2 s after any input, then gone.
// Never used over HDR patterns (those use the HUD). The styles are the players' own overlay and level-meter styles.
import { h, MONO } from './dom';
import { fmtDuration } from './playlist';

export const BAR_MS = 2000;
const REFRESH_MS = 200;

export interface BarState { title: string; position: number; duration: number }

export const barTime = (position: number, duration: number): string =>
  `${fmtDuration(Number.isFinite(position) ? position : 0) || '0:00'} / ${fmtDuration(duration) || '?'}`;

export interface PlayBar {
  /** Show (or keep showing) the bar for BAR_MS. `note` replaces the time line's extra text. */
  show(note?: string): void;
  hide(): void;
}

export function createPlayBar(parent: HTMLElement, read: () => BarState | null): PlayBar {
  const el = h('div', 'position:absolute;left:12px;right:12px;bottom:12px;display:none;flex-direction:column;gap:6px;' +
    `background:rgba(0,0,0,.7);color:#eee;${MONO}font-size:18px;text-align:left;padding:8px 12px;border-radius:4px;pointer-events:none;z-index:2`);
  const title = h('div', 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis');
  const time = h('div', '');
  const track = h('div', 'position:relative;height:6px;background:#222;border-radius:4px;overflow:hidden');
  const fill = h('div', 'position:absolute;left:0;top:0;bottom:0;width:0;background:#4c8');
  track.append(fill);
  el.append(title, time, track);
  parent.appendChild(el);
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let tick: ReturnType<typeof setInterval> | null = null;
  let note = '';

  const draw = (): void => {
    const s = read();
    if (!s) return;
    title.textContent = s.title;
    time.textContent = barTime(s.position, s.duration) + (note ? `   ${note}` : '');
    const k = s.duration > 0 && Number.isFinite(s.duration) ? Math.min(1, Math.max(0, s.position / s.duration)) : 0;
    fill.style.width = `${(k * 100).toFixed(1)}%`;
  };
  const hide = (): void => {
    if (hideTimer) clearTimeout(hideTimer);
    if (tick) clearInterval(tick);
    hideTimer = null; tick = null; note = '';
    el.style.display = 'none';
  };
  return {
    show(text?: string): void {
      if (text !== undefined) note = text;
      draw();
      el.style.display = 'flex';
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, BAR_MS);
      tick ??= setInterval(draw, REFRESH_MS);
    },
    hide,
  };
}
