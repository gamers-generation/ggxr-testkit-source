// SPDX-License-Identifier: GPL-3.0-only
// Pure helpers for the playlist slate layer and the burned-in label (no DOM; used by the test host and the panel).
import type { SyncRun } from '../types';

/** How long the slate's frame counter stays up after the flash (s). The step's own test starts right after it. */
export const SLATE_HOLD_SEC = 1;

export type Corner = 'tl' | 'tr' | 'bl' | 'br';

/** Total slate time in ms: countdown + hold (0 when the step has no slate). */
export function slateTotalMs(slate: SyncRun['slate'] | undefined): number {
  if (!slate) return 0;
  const cd = Number.isFinite(slate.countdownSec) ? Math.max(0, Math.min(10, slate.countdownSec)) : 3;
  return Math.round((cd + SLATE_HOLD_SEC) * 1000);
}

/** Parameters for the sync-slate module for one step. */
export function slateParams(slate: NonNullable<SyncRun['slate']>): Record<string, unknown> {
  return {
    countdownSec: Number.isFinite(slate.countdownSec) ? Math.max(0, Math.min(10, slate.countdownSec)) : 3,
    label: slate.label,
    flash: slate.flash,
    beep: slate.beep,
    beepDb: -12,
    holdSec: SLATE_HOLD_SEC,
  };
}

/** Elapsed time as mm:ss.t (tenths). Negative times show as 00:00.0. */
export function fmtElapsed(ms: number): string {
  const t = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 100));
  const tenths = t % 10;
  const s = Math.floor(t / 10) % 60;
  const m = Math.floor(t / 600);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
}

/** Inline CSS for the corner position of the label box. */
export function cornerCss(corner: Corner, margin = 12): string {
  const v = corner === 'tl' || corner === 'tr' ? `top:${margin}px` : `bottom:${margin}px`;
  const h = corner === 'tl' || corner === 'bl' ? `left:${margin}px` : `right:${margin}px`;
  return `${v};${h}`;
}

/** Plain white text on a 60 % black box, small and crisp: no blur, no transforms, no smoothing tricks. */
export const OVERLAY_CSS =
  'position:fixed;z-index:11;padding:4px 8px;background:rgba(0,0,0,.6);color:#fff;font:500 14px/20px "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;' +
  'white-space:pre;pointer-events:none;border-radius:4px;text-shadow:none;letter-spacing:0;-webkit-font-smoothing:auto;';

/** The clock inside the label: mono, tabular, fixed width so the digits do not move. */
export const OVERLAY_CLOCK_CSS =
  'display:inline-block;min-width:7ch;text-align:right;margin-left:16px;font:400 14px/20px "Cascadia Mono",Consolas,ui-monospace,monospace;font-variant-numeric:tabular-nums;';
