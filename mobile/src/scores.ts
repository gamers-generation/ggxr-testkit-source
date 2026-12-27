// SPDX-License-Identifier: GPL-3.0-only
// On-device scorecard: the desktop keeps it in the main process (userData); here it lives in the WebView's localStorage.
// Same data shape (DeviceScorecard[]) and the same pure helpers (core/ui/scorecard.ts), so an exported JSON file merges
// into the desktop scorecard (its Import uses mergeCards).
import type { DeviceScorecard, ScoreEntry } from '../../core/types';
import { PowerCardStore, type CardStore } from '../../core/power/store';
import { addEntry, cardsToJson, deleteEntry, devicesCsv, entriesCsv, parseCardsText, ScoreIngestor, type TargetInfo } from '../../core/ui/scorecard';

export const STORE_KEY = 'ggxr.android.scorecard.v1';
/** Estimated power results, kept apart so the scorecard itself never mentions power while the toggle is off. */
export const POWER_KEY = 'ggxr.android.scorecard-power.v1';
export const POWER_ON_KEY = 'ggxr.android.power';

export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void }

/** The toggle; anything but an explicit "on" is off. */
export function powerEnabled(kv: KV): boolean { try { return kv.getItem(POWER_ON_KEY) === 'on'; } catch { return false; } }

/** How many device cards are saved (scores and estimated power), whatever the power toggle says. */
export function savedCards(kv: KV): number { return cardsIn(kv, STORE_KEY).load().length + cardsIn(kv, POWER_KEY).load().length; }

/** Cards in one localStorage key; the list stays in memory when the storage is full. */
function cardsIn(kv: KV, key: string): CardStore {
  let cache: DeviceScorecard[] | null = null;
  return {
    load() {
      if (!cache) { try { const t = kv.getItem(key); cache = t ? parseCardsText(t) : []; } catch { cache = []; } }
      return cache;
    },
    set(list) { cache = list; try { kv.setItem(key, cardsToJson(list)); } catch { /* storage full: keep in memory */ } },
  };
}

export class LocalScorecard {
  private cards: DeviceScorecard[];
  private readonly store: PowerCardStore;
  private readonly ingest: ScoreIngestor;
  private readonly listeners = new Set<() => void>();

  constructor(kv: KV, private readonly target: () => TargetInfo, private readonly powerOn: () => boolean = () => false) {
    this.store = new PowerCardStore(cardsIn(kv, STORE_KEY), cardsIn(kv, POWER_KEY), powerOn);
    this.cards = this.store.load();
    this.ingest = new ScoreIngestor({
      file: (e) => this.file(e),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    });
  }

  /** Feed every ctx.log() event of a test; non-score events are ignored by the ingestor. */
  push(event: string, data: unknown, testId?: string): void { this.ingest.push({ event, data }, testId); }
  flush(): void { this.ingest.flush(); }

  file(e: ScoreEntry): void { this.fileTo(this.target(), e); }
  fileTo(target: TargetInfo, e: ScoreEntry): void {
    this.cards = addEntry(this.cards, target, e);
    this.save();
  }

  /** Call after the Estimated power toggle changed: shows or hides the saved power results. */
  reload(): void {
    this.cards = this.store.load();
    for (const l of this.listeners) l();
  }

  remove(deviceKey: string, entryId: string): void {
    this.cards = deleteEntry(this.cards, deviceKey, entryId);
    this.save();
  }

  all(): DeviceScorecard[] { return this.cards; }
  onChange(cb: () => void): () => void { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }

  toJson(): string { return cardsToJson(this.cards); }
  toCsv(which: 'devices' | 'entries'): string { return which === 'devices' ? devicesCsv(this.cards, this.powerOn()) : entriesCsv(this.cards); }

  private save(): void {
    this.store.set(this.cards);
    for (const l of this.listeners) l();
  }
}
