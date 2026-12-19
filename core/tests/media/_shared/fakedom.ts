// SPDX-License-Identifier: GPL-3.0-only
// Minimal fake DOM for driving media/audio TestModules under node (vitest). Test-only.
import type { DisplayInfo, MediaItem, TestContext } from '../../../types';

export class FakeEl {
  tag: string; style: Record<string, any> & { cssText?: string } = {};
  children: FakeEl[] = []; parent: FakeEl | null = null;
  attrs: Record<string, string> = {};
  listeners: Record<string, ((e: any) => void)[]> = {};
  textContent = ''; value = ''; checked = false; type = ''; src = ''; id = ''; className = ''; disabled = false;
  innerHTML = ''; title = ''; placeholder = ''; href = ''; download = ''; htmlFor = ''; name = ''; min = ''; max = ''; step = '';
  // media element state
  paused = true; volume = 1; muted = false; loop = false; preload = ''; currentTime = 0; duration = 30;
  videoWidth = 1920; videoHeight = 1080; playCalls = 0; loadCalls = 0; pauseCalls = 0; clicked = 0;
  canPlay: (mime: string) => string = () => 'probably';
  constructor(tag: string) { this.tag = tag; }
  get tagName() { return this.tag.toUpperCase(); }
  appendChild(c: FakeEl) { c.parent?.removeChild(c); c.parent = this; this.children.push(c); return c; }
  append(...cs: FakeEl[]) { cs.forEach((c) => this.appendChild(c)); }
  removeChild(c: FakeEl) { this.children = this.children.filter((x) => x !== c); c.parent = null; return c; }
  remove() { this.parent?.removeChild(this); }
  replaceChildren(...cs: FakeEl[]) { this.children.forEach((c) => (c.parent = null)); this.children = []; cs.forEach((c) => this.appendChild(c)); }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  removeAttribute(k: string) { delete this.attrs[k]; if (k === 'src') this.src = ''; }
  addEventListener(t: string, f: (e: any) => void) { (this.listeners[t] ??= []).push(f); }
  removeEventListener(t: string, f: (e: any) => void) { this.listeners[t] = (this.listeners[t] ?? []).filter((x) => x !== f); }
  fire(t: string, e: any = {}) { (this.listeners[t] ?? []).forEach((f) => f({ target: this, preventDefault() {}, ...e })); }
  focus() {}
  click() { this.clicked++; this.fire('click'); }
  play() { this.playCalls++; this.paused = false; return Promise.resolve(); }
  pause() { this.pauseCalls++; this.paused = true; }
  load() { this.loadCalls++; }
  canPlayType(m: string) { return this.canPlay(m); }
  getVideoPlaybackQuality() { return { droppedVideoFrames: 3, totalVideoFrames: 300 }; }
  /** Text of this subtree. */
  get text(): string { return [this.textContent, ...this.children.map((c) => c.text)].join('\n'); }
  find(pred: (e: FakeEl) => boolean): FakeEl[] {
    return [...(pred(this) ? [this] : []), ...this.children.flatMap((c) => c.find(pred))];
  }
}

export interface FakeTimer { fn: () => void; ms: number; id: number; cleared: boolean; once: boolean }
export interface Fake {
  el: FakeEl; ctx: TestContext; huds: string[]; logs: { e: string; d: unknown }[];
  created: FakeEl[]; store: Map<string, string>; blobs: unknown[]; timers: FakeTimer[];
  /** Fire every live interval/timeout whose period is `ms` (all when omitted). */
  tick(ms?: number): void;
  restore(): void;
}

export function installFakeMediaDom(
  items: MediaItem[], params: Record<string, unknown> = {},
  opts: { hdr?: boolean; identity?: DisplayInfo['identity']; canPlay?: (mime: string) => string } = {},
): Fake {
  const g = globalThis as any;
  const keys = ['document', 'window', 'localStorage', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
    'matchMedia', 'URL', 'Blob', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const saved: Record<string, any> = {};
  const had: Record<string, boolean> = {};
  for (const k of keys) { had[k] = k in g; saved[k] = g[k]; }
  const created: FakeEl[] = [];
  const store = new Map<string, string>();
  const blobs: unknown[] = [];
  const timers: FakeTimer[] = [];
  let tid = 0;
  const mk = (fn: () => void, ms: number, once: boolean) => { const t = { fn, ms, id: ++tid, cleared: false, once }; timers.push(t); return t.id; };
  const clr = (id: number) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; };
  g.document = {
    createElement: (tag: string) => { const e = new FakeEl(tag); if (opts.canPlay) e.canPlay = opts.canPlay; created.push(e); return e; },
    addEventListener() {}, removeEventListener() {},
    body: new FakeEl('body'),
  };
  g.window = { innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  g.setInterval = (fn: () => void, ms: number) => mk(fn, ms, false);
  g.clearInterval = clr;
  g.setTimeout = (fn: () => void, ms: number) => mk(fn, ms, true);
  g.clearTimeout = clr;
  g.matchMedia = (q: string) => ({ matches: q.includes('dynamic-range') ? !!opts.hdr : false });
  g.URL = { createObjectURL: (b: unknown) => { blobs.push(b); return 'blob:fake'; }, revokeObjectURL() {} };
  g.Blob = class { constructor(public parts: unknown[], public opts?: unknown) {} };
  g.requestAnimationFrame = () => 1;
  g.cancelAnimationFrame = () => {};
  const huds: string[] = [];
  const logs: Fake['logs'] = [];
  const ctx: TestContext = {
    display: { width: 1920, height: 1080, dpr: 1, hz: 60, hdr: !!opts.hdr, gamut: 'srgb', identity: opts.identity },
    params,
    media: (id) => `ggxr-media://pack/${id}`,
    mediaItems: (f) => items.filter((i) => (!f?.kind || i.kind === f.kind) && (!f?.tag || i.tags.includes(f.tag)) &&
      (f?.hdr === undefined || i.variants.some((v) => v.hdr === f.hdr))),
    hud: (t) => { huds.push(t); }, log: (e, d) => { logs.push({ e, d }); },
  };
  const el = new FakeEl('div');
  return {
    el, ctx, huds, logs, created, store, blobs, timers,
    tick(ms) {
      for (const t of [...timers]) {
        if (t.cleared || (ms !== undefined && t.ms !== ms)) continue;
        if (t.once) t.cleared = true;
        t.fn();
      }
    },
    restore() { for (const k of keys) { if (had[k]) g[k] = saved[k]; else delete g[k]; } },
  };
}

export const settle = async (n = 12): Promise<void> => { for (let i = 0; i < n; i++) await Promise.resolve(); };

export const fakeItem = (over: Partial<MediaItem> & { id: string }): MediaItem => ({
  title: over.id, kind: 'video', purpose: 'test', tags: [], loop: true, licenseId: 'local',
  variants: [{ file: `${over.id}.mp4`, codec: 'h264', mime: 'video/mp4; codecs="avc1.640028"', hdr: false, bytes: 1000 }],
  ...over,
});
