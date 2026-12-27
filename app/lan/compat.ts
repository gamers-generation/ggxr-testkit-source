// SPDX-License-Identifier: GPL-3.0-only
// Talking to a different app version over LAN sync. hello and welcome carry the app version and the test ids it knows
// (both optional, ignored by 0.1.3's parser). A peer or host without them is 0.1.3 / 0.1.4: it gets old ids through the
// alias table, or nothing and a plain message. Pure: used by the main process, the browser pages and the panel.
import { version } from '../../package.json';
import { ENTRY_VIEWS, oldRef, resolveRef, SUITE_ALIASES, TEST_ALIASES, type OldRef, type Params } from '../../core/tests/aliases';
import { CATALOG_IDS } from '../../core/tests/catalog';

export const APP_VERSION: string = version;
export const UPDATE_MESSAGE = 'Update the app on the other device';

/** Every entry and view id this version can open. */
export const KNOWN_IDS: readonly string[] = [...new Set([...CATALOG_IDS, ...Object.values(ENTRY_VIEWS).flat()])];

/** What hello and welcome say about this app. */
export const appInfo = (): { app: string; ids: string[] } => ({ app: APP_VERSION, ids: [...KNOWN_IDS] });

export interface ConcreteRef { testId: string; view?: string; params: Params }

/** A run (old or current ids) as the entry, the view it will show, and the params. */
export function concreteRef(ref: { testId: string; view?: string; params?: Params }): ConcreteRef {
  const r = resolveRef(ref);
  const view = r.view ?? (Object.prototype.hasOwnProperty.call(ENTRY_VIEWS, r.testId) ? ENTRY_VIEWS[r.testId][0] : undefined);
  return { testId: r.testId, ...(view ? { view } : {}), params: r.params ?? {} };
}

/** How one peer gets the current reference: as is, as an old test (`old`), or not at all. */
export type PeerPlan = { ok: true; old?: OldRef } | { ok: false };

/** `ids` = the peer's known ids from its hello; undefined = a peer from before they were sent. */
export function planFor(ids: readonly string[] | undefined, ref: ConcreteRef): PeerPlan {
  if (ids) return ids.includes(ref.testId) && (!ref.view || ids.includes(ref.view)) ? { ok: true } : { ok: false };
  const old = oldRef(ref.testId, ref.view, ref.params);
  return old ? { ok: true, old } : { ok: false };
}

/** Peer side: can this app open what the host sent? */
export function canOpen(run: { testId: string; view?: string; params?: Params }): boolean {
  const r = concreteRef(run);
  return KNOWN_IDS.includes(r.testId) && (!r.view || KNOWN_IDS.includes(r.view));
}

/** A "switch view" id this app understands (current, or one the alias table translates). */
export const knownViewId = (id: string): boolean =>
  KNOWN_IDS.includes(id) || Object.prototype.hasOwnProperty.call(TEST_ALIASES, id) || Object.prototype.hasOwnProperty.call(SUITE_ALIASES, id);

/**
 * Views that 0.1.3 kept as separate tests and that now share one view's settings (or moved to another entry). When an
 * older host switches from or to one of them, the run is opened again by its old id, so no setting of the other one stays.
 */
export const SHARED_VIEW_IDS: ReadonlySet<string> = new Set([
  'solid-color', 'dead-pixel-hunt', 'uniformity', 'mura-burnin', 'geometry', 'chromatic-aberration', 'reflections', 'stray-light',
]);
