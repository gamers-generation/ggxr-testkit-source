// SPDX-License-Identifier: GPL-3.0-only
// Shared controller input for the panel, the test window and the media players. Glue over the pure engine: reads
// navigator.getGamepads(), keeps the tracker, applies layout + bindings, persists settings. All browser access is injectable.
import { configFor, defaultSettings, detectLayout, effectiveLayout, loadSettings, newlyPressed, captureIndex, rebind, saveSettings, STORAGE_KEY, type KV, type LayoutChoice, type PadLayout, type PadSettings } from './padconfig';
import { extraPadCount, extraPads, mergePads, mergeSnapshots, onSourcesChange, type PadLike } from './padsources';
import { NO_ANALOG, snapshotOf, stepPad, type Analog, type BindAction, type PadAction, type PadSnapshot, type PadTracker } from './gamepad';

export interface PadFrame { actions: PadAction[]; analog: Analog; connected: boolean }
const EMPTY: PadFrame = { actions: [], analog: NO_ANALOG, connected: false };
/** sticksAsDirs: false when something else uses the left stick. media: the player mapping (see stepPad).
 *  menu: a menu or dialog is up, so the menu buttons apply. */
export interface PollOpts { sticksAsDirs?: boolean; media?: boolean; menu?: boolean }

export interface PadInputDeps {
  getPads?: () => ArrayLike<PadLike>;
  storage?: KV | null;
  /** Window-like event target (connect / disconnect / blur / focus / storage). Omit in tests. */
  target?: { addEventListener(t: string, f: (e: any) => void): void } | null;
}

export class PadInput {
  private tracker: PadTracker | null = null;
  private count = 0;
  private id = '';
  private settings: PadSettings;
  private prevButtons: boolean[] | null = null;
  private listeners = new Set<() => void>();
  private capturing: ((idx: number) => void) | null = null;
  private rawCapture = false;
  private demo: PadLayout | null = null;
  private readonly getPads: () => ArrayLike<PadLike>;
  private readonly storage: KV | null;

  constructor(deps: PadInputDeps = {}) {
    this.getPads = deps.getPads ?? (() => (typeof navigator !== 'undefined' && navigator.getGamepads ? (navigator.getGamepads() as ArrayLike<PadLike>) : []));
    this.storage = deps.storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : deps.storage;
    this.settings = loadSettings(this.storage);
    onSourcesChange(() => { this.tracker = null; this.prevButtons = null; this.emit(); });
    const t = deps.target === undefined ? (typeof window !== 'undefined' ? window : null) : deps.target;
    if (t) {
      t.addEventListener('gamepadconnected', (e) => { this.count++; this.tracker = null; this.prevButtons = null; this.id = String(e?.gamepad?.id ?? this.id); this.emit(); });
      t.addEventListener('gamepaddisconnected', () => { this.count = Math.max(0, this.count - 1); this.tracker = null; this.prevButtons = null; this.emit(); });
      t.addEventListener('blur', () => { this.tracker = null; this.prevButtons = null; });
      t.addEventListener('focus', () => { this.tracker = null; this.prevButtons = null; });
      // The panel and the test window are separate pages sharing one origin: a remap in one reaches the other.
      t.addEventListener('storage', (e) => { if (e?.key === STORAGE_KEY) { this.settings = loadSettings(this.storage); this.emit(); } });
    }
  }

  /** QA / screenshots: pretend a pad of this layout is connected. */
  setDemo(layout: PadLayout | null): void { this.demo = layout; this.emit(); }
  get connected(): boolean { return this.count > 0 || this.demo !== null || extraPadCount() > 0; }
  get padId(): string { return this.id; }
  get layout(): PadLayout { return this.demo ?? effectiveLayout(this.settings, this.id); }
  getSettings(): PadSettings { return this.settings; }
  onChange(cb: () => void): () => void { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }
  private emit(): void { for (const l of [...this.listeners]) l(); }

  private update(s: PadSettings): void { this.settings = s; saveSettings(this.storage, s); this.emit(); }
  setLayout(l: LayoutChoice): void { this.update({ ...this.settings, layout: l }); }
  bind(role: BindAction, idx: number | null): void { this.update({ ...this.settings, bindings: rebind(this.settings.bindings, role, idx) }); }
  reset(): void { this.update({ ...defaultSettings(), asked: this.settings.asked }); }
  /** Ask "Press the button marked A" now? Once, for a real pad that is not a PlayStation one, while the layout is automatic. */
  get needsLayoutQuestion(): boolean {
    return this.demo === null && this.connected && !this.settings.asked && this.settings.layout === 'auto' && detectLayout(this.id) !== 'playstation';
  }
  /** The answer (null = skipped: the layout stays automatic). */
  answerLayout(l: 'xbox' | 'nintendo' | null): void { this.update({ ...this.settings, ...(l ? { layout: l } : {}), asked: true }); }

  private current(): PadSnapshot | null {
    if (!this.connected) return null;
    // Pads from every source (the browser's and, on Android, the native shell's), a pad seen twice counted once.
    const pads = mergePads(extraPads(), Array.from(this.getPads()));
    const snaps: PadSnapshot[] = [];
    for (const p of pads) {
      const s = snapshotOf(p);
      if (s) { if (snaps.length === 0 && p?.id) this.id = p.id; snaps.push(s); }
    }
    return mergeSnapshots(snaps);
  }

  /** Poll once per frame. */
  poll(now: number, opts: PollOpts = {}): PadFrame {
    const snap = this.current();
    if (this.capturing) {
      // Remap capture: swallow input; the first newly pressed bindable button is the answer.
      const idx = snap ? newlyPressed(this.prevButtons, snap.buttons) : null;
      this.prevButtons = snap ? [...snap.buttons] : null;
      this.tracker = null;
      if (idx !== null) {
        const bound = this.rawCapture ? idx : captureIndex(idx, this.layout === 'nintendo');
        const cb = this.capturing;
        if (bound !== null && cb) { this.capturing = null; cb(bound); }
      }
      return { ...EMPTY, connected: !!snap };
    }
    const r = stepPad(this.tracker, snap, now, configFor(this.settings, this.layout, opts.sticksAsDirs !== false, opts.media === true, opts.menu === true));
    this.tracker = r.tracker;
    return { actions: r.actions, analog: r.analog, connected: !!snap };
  }

  /** Press-to-bind: the next bindable button pressed calls back with its label-space index (raw: its physical index).
   *  Returns a cancel function. */
  capture(cb: (idx: number) => void, raw = false): () => void {
    this.capturing = cb;
    this.rawCapture = raw;
    this.prevButtons = null;
    return () => { if (this.capturing === cb) this.capturing = null; this.tracker = null; };
  }
  get isCapturing(): boolean { return this.capturing !== null; }
}

let shared: PadInput | null = null;
/** The one PadInput of this page (the panel / test host / launcher poll it; a second instance would race for button edges). */
export const sharedPad = (): PadInput => (shared ??= new PadInput());
