// SPDX-License-Identifier: GPL-3.0-only
// "Swap displays" on Android (pure part): a web view cannot move to the other screen, so the test is started there again
// with its view, settings and media position. The decision itself is planAndroidSwap (app/swap-logic.ts).
import { BLOCKS, type SwapBlock } from '../../app/swap-logic';

/** A running test as it is carried over. There is deliberately no field for a warning acceptance: the other screen asks again. */
export interface TestSnapshot {
  testId: string;
  params: Record<string, unknown>;
  view?: string;
  viewParams?: Record<string, Record<string, unknown>>;
  resume?: Record<string, unknown>;
}

export interface AndroidSwapState {
  /** A display mode change waits for Keep or Revert. */
  modePending: boolean;
  powerRunning: boolean;
  /** The photosensitivity warning is up (on the phone, or mirrored for the external display). */
  gateUp: boolean;
  dialogOpen: boolean;
  /** What the running test says it is busy with. */
  testBusy: SwapBlock | null;
}

export function androidBlocks(s: AndroidSwapState): SwapBlock[] {
  const out: SwapBlock[] = [];
  if (s.gateUp) out.push(BLOCKS.gate);
  if (s.modePending) out.push(BLOCKS.mode);
  if (s.powerRunning) out.push(BLOCKS.power);
  if (s.testBusy) out.push(s.testBusy);
  if (s.dialogOpen) out.push(BLOCKS.dialog);
  return out;
}

/** A picked file is a blob: URL of the phone's own web view; the external display cannot open it. */
export const phoneOnly = (snap: TestSnapshot | null): boolean => snap?.resume?.localOnly === true;
