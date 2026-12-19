// SPDX-License-Identifier: GPL-3.0-only
// Credits & licences rows (pure). Public items list attribution + licence from the pack's LICENSES data;
// the local-media build also lists local items as "local media: not for distribution".
import type { Flavor, MediaItem } from '../core/types';
import type { CreditRow } from './shared';
import { isLocalLicense } from '../core/flavor';
import { isUnknownLicense } from './media-pack';

export interface LedgerEntry { source?: string; license?: string; attribution?: string; shipUnmodifiedOnly?: boolean }
export type Ledger = Record<string, LedgerEntry>;

/** LICENSES.json is `{ version, files: { "<pack-relative path>": entry } }`; tolerate a bare map too. */
export function parseLedger(raw: string | null | undefined): Ledger {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return {};
    const files = (v as { files?: unknown }).files;
    const map = typeof files === 'object' && files !== null ? files : v;
    const out: Ledger = {};
    for (const [k, e] of Object.entries(map as Record<string, unknown>)) {
      if (typeof e === 'object' && e !== null && !Array.isArray(e)) out[k.replace(/\\/g, '/')] = e as LedgerEntry;
    }
    return out;
  } catch { return {}; }
}

export const LOCAL_NOTE = 'local media: not for distribution';
/** Items whose licence is unknown (local-media build only): shown honestly, never as a public credit. */
export const UNKNOWN_NOTE = 'licence unknown: local media only, not for distribution';

export function buildCredits(items: readonly MediaItem[], ledger: Ledger, flavor: Flavor): CreditRow[] {
  const rows: CreditRow[] = [];
  for (const it of items) {
    if (it.licenseId === 'own') continue;
    if (isLocalLicense(it.licenseId)) {
      if (flavor === 'local') rows.push({ id: it.id, title: it.title, scope: 'local', license: LOCAL_NOTE, attribution: '' });
      continue;
    }
    if (isUnknownLicense(it.licenseId)) {
      // Never listed as a public item. The local-media build says plainly that the licence is unknown.
      if (flavor === 'local') rows.push({ id: it.id, title: it.title, scope: 'local', license: UNKNOWN_NOTE, attribution: '' });
      continue;
    }
    // Ledger lookup: by licenseId key first, then by any variant file path.
    let entry: LedgerEntry | undefined = ledger[it.licenseId];
    if (!entry) for (const v of it.variants) { if (ledger[v.file]) { entry = ledger[v.file]; break; } }
    rows.push({
      id: it.id,
      title: it.title,
      scope: 'public',
      license: entry?.license ?? it.licenseId,
      attribution: entry?.attribution ?? it.attribution ?? '',
      ...(entry?.source ? { source: entry.source } : {}),
      ...(entry?.shipUnmodifiedOnly ? { shipUnmodifiedOnly: true } : {}),
    });
  }
  return rows.sort((a, b) => (a.scope === b.scope ? a.title.localeCompare(b.title) : a.scope === 'public' ? -1 : 1));
}
