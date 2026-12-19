// SPDX-License-Identifier: GPL-3.0-only
// First-run media prompt (Lite build): when a public build starts with no pack, offer the download once.
// Deciding to show it touches nothing on the network: the size comes from the build's release hint.
import type { Flavor } from '../../core/types';
import type { FirstRunPrompt } from '../shared';

export interface FirstRunInput {
  flavor: Flavor;
  /** The prompt was answered before (Download now, a folder, or Later). */
  answered: boolean;
  /** A pack was found (bundled with the Full zip, downloaded, copied, or a chosen folder). */
  packFound: boolean;
  /** The build has a download source (GitHub owner set). */
  configured: boolean;
  hint: { version: string; bytes: number };
  installDir: string;
  source: string;
}

/** The local-media build never downloads, so it never asks. */
export function firstRunPrompt(i: FirstRunInput): FirstRunPrompt | null {
  if (i.flavor !== 'public' || i.answered || i.packFound || !i.configured) return null;
  return { version: i.hint.version, bytes: i.hint.bytes, installDir: i.installDir, source: i.source };
}
