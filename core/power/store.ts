// SPDX-License-Identifier: GPL-3.0-only
// The scorecard store with the estimated-power toggle applied. Power entries are kept in their own file (desktop) or
// key (Android): with the toggle off nothing about power is read into, written to or exported from the scorecard, and
// what was saved earlier comes back when the toggle is turned on again. Pure: the two stores are passed in.
import type { DeviceScorecard } from '../types';
import { mergeCards } from '../ui/scorecard';
import { splitPower } from './data';

export interface CardStore { load(): DeviceScorecard[]; set(list: DeviceScorecard[]): void }

export class PowerCardStore implements CardStore {
  constructor(private readonly main: CardStore, private readonly power: CardStore, private readonly on: () => boolean) {}

  load(): DeviceScorecard[] {
    const s = splitPower(this.main.load());
    if (!this.on()) return s.cards;
    const extra = mergeCards(this.power.load(), s.power);
    if (!extra.some((c) => c.entries.length)) return s.cards;
    return mergeCards(s.cards, extra.filter((c) => c.entries.length)).map((c) => (extra.some((x) => x.deviceKey === c.deviceKey && x.entries.length)
      ? { ...c, entries: [...c.entries].sort((a, b) => a.at.localeCompare(b.at)) } : c));
  }

  /** Replaces the list. With the toggle off, saved power entries stay untouched and new ones (an import) join them unseen. */
  set(list: DeviceScorecard[]): void {
    // Power entries found in the scorecard itself move to their own store first, so they are not lost.
    const stray = splitPower(this.main.load()).power;
    const s = splitPower(list);
    // A card that only ever held power entries is not written to the scorecard, not even as an empty one.
    const only = new Set(s.power.map((c) => c.deviceKey));
    this.main.set(s.cards.filter((c) => c.entries.length > 0 || !!c.claimed || !only.has(c.deviceKey)));
    if (this.on()) this.power.set(s.power);
    else if (s.power.length || stray.length) this.power.set(mergeCards(mergeCards(this.power.load(), stray), s.power));
  }

  save(list: DeviceScorecard[]): DeviceScorecard[] { this.set(list); return this.load(); }
}
