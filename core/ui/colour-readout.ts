// SPDX-License-Identifier: GPL-3.0-only
// The gamut / HDR / EDID text readout for the Display panel and the Quick check report. EDID belongs to the chosen
// display; the browser's colour queries belong to the screen this window is on, and are labelled that way when the two
// differ. (Whether the operating system has HDR on for a display is in the panel's Link row.)
import type { DisplayDescriptor } from '../../app/shared';
import { pickerName } from '../../app/display-name';
import { collectRows, type Row } from '../tests/color/wide-colour/info';
import type { DisplayInfo } from '../types';

export interface ColourReadout {
  /** About the chosen display (EDID). */
  display: Row[];
  /** What the browser reports, about the screen this window is on. */
  screen: Row[];
  /** Set when that screen is not the chosen display. */
  note: string;
}

export function colourReadout(d: DisplayDescriptor, here: DisplayDescriptor | null, collect: (i: DisplayInfo) => Row[] = collectRows): ColourReadout {
  const info: DisplayInfo = {
    width: d.bounds.width, height: d.bounds.height, dpr: d.scaleFactor, hz: d.refreshRate, hdr: false,
    gamut: 'unknown', ...(d.identity ? { identity: d.identity } : {}),
  };
  const rows = collect(info);
  const edid = rows.filter((r) => !r.screen && r.label.startsWith('EDID'));
  return {
    display: edid,
    screen: rows.filter((r) => r.screen),
    note: here && here.id !== d.id ? `Browser colour queries describe the screen this window is on (${pickerName(here.label, here.identity)}), not ${pickerName(d.label, d.identity)}.` : '',
  };
}
