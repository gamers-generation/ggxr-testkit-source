// SPDX-License-Identifier: GPL-3.0-only
// Native gamepad source: the Android shell (GamepadBridge.kt) calls window.__ggxrNativePad(msg) with a standard-mapping
// snapshot of each pad whose input reaches the app as KeyEvent / MotionEvent. This turns them into Gamepad look-alikes for
// core/runner/padinput.ts, which merges them with navigator.getGamepads() (a pad seen through both is counted once).
import { registerPadSource, type PadLike, type PadSource } from '../../core/runner/padsources';

const MAX_PADS = 8;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface NativePad { id: number; name: string; buttons: boolean[]; axes: number[]; /** pressed since the last read */ latched: boolean[] }

export class NativePadSource implements PadSource {
  private pads_ = new Map<number, NativePad>();
  private listeners = new Set<() => void>();

  /** One message from the shell. Anything malformed is dropped. Returns true when the pad list changed (connect / disconnect). */
  handle(raw: unknown): boolean {
    if (!isObj(raw) || typeof raw.id !== 'number' || !Number.isInteger(raw.id) || raw.id < 0) return false;
    const id = raw.id;
    if (raw.connected === false) {
      const had = this.pads_.delete(id);
      if (had) this.emit();
      return had;
    }
    if (!Array.isArray(raw.buttons) || !Array.isArray(raw.axes)) return false;
    const known = this.pads_.get(id);
    if (!known && this.pads_.size >= MAX_PADS) return false;
    const name = typeof raw.name === 'string' && raw.name ? raw.name.slice(0, 120) : 'Gamepad';
    const buttons = raw.buttons.slice(0, 32).map((b) => b === true || b === 1);
    const axes = raw.axes.slice(0, 8).map((v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0));
    // A tap shorter than a frame (down and up between two polls) must still be seen once: a press is latched until read.
    const latched = buttons.map((b, i) => (b && !known?.buttons[i]) || (known?.latched[i] ?? false));
    this.pads_.set(id, { id, name, buttons, axes, latched });
    if (!known) this.emit();
    return !known;
  }

  /** Gamepad look-alikes in standard mapping; the id is the device name (with vendor / product when Android gave them).
   *  A button pressed since the last read shows as pressed once, even if it was already released (latched taps are consumed). */
  pads(): PadLike[] {
    return [...this.pads_.values()].map((p) => {
      const buttons = p.buttons.map((down, i) => ({ pressed: down || p.latched[i] }));
      p.latched = p.buttons.map(() => false);
      return { id: p.name, mapping: 'standard', buttons, axes: p.axes };
    });
  }

  get count(): number { return this.pads_.size; }
  padCount(): number { return this.pads_.size; }
  onChange(cb: () => void): () => void { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }
  private emit(): void { for (const l of [...this.listeners]) l(); }
}

/** Create the source, register it with the input layer and expose the receiver the shell calls. Idempotent per window. */
export function installNativePad(win: { __ggxrNativePad?: (m: unknown) => void } = window as never): NativePadSource {
  const src = new NativePadSource();
  registerPadSource(src);
  win.__ggxrNativePad = (m) => { src.handle(m); };
  return src;
}
