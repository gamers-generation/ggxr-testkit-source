// SPDX-License-Identifier: GPL-3.0-only
// Timing harness mode: `electron . --ggxr-timing=<json>` (driven by scripts/timing.mjs).
// Opens ONE real, visible, borderless fullscreen test window (no panel) on the chosen display, runs a test for N seconds,
// records every ctx.log event, and writes JSON with the window's own frame-clock summary.
import { app, BrowserWindow, ipcMain, screen, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pacingMessage, pacingMismatch } from './pacing';
import { CH, type DisplayDescriptor, type TimingSummary } from './shared';

export interface TimingOptions {
  test: string;
  display: string;
  seconds: number;
  params: Record<string, unknown>;
  acceptFlash: boolean;
  view?: string;
  out: string;
}

export function parseTimingArg(argv: readonly string[]): TimingOptions | null {
  const arg = argv.find((a) => a.startsWith('--ggxr-timing='));
  if (!arg) return null;
  const o = JSON.parse(arg.slice('--ggxr-timing='.length));
  return {
    test: String(o.test),
    display: String(o.display ?? 'auto'),
    seconds: Number(o.seconds),
    params: o.params && typeof o.params === 'object' ? o.params : {},
    acceptFlash: o.acceptFlash === true,
    ...(typeof o.view === 'string' && o.view ? { view: o.view } : {}),
    out: String(o.out),
  };
}

/** Resolve --display: "auto" -> app default, small integer -> index in getAllDisplays() order, else a display id. */
export function resolveDisplayArg(arg: string, list: readonly DisplayDescriptor[], autoId: number | null): DisplayDescriptor | string {
  if (arg === 'auto') {
    return list.find((d) => d.id === autoId) ?? 'no display available';
  }
  if (!/^\d+$/.test(arg)) return `bad --display "${arg}" (use an index, a display id, or auto)`;
  const n = Number(arg);
  if (n < list.length) return list[n];
  return list.find((d) => d.id === n) ?? `no display with index or id ${arg} (have ${list.length}: ${list.map((d, i) => `${i}=${d.id}`).join(', ')})`;
}

interface TimingDeps {
  rendererDir: string;
  secureWebPrefs: Record<string, unknown>;
  prepare(): Promise<void>;
  descriptors(): DisplayDescriptor[];
  autoDisplayId(): number | null;
  hardenWebContents(c: WebContents, rendererDir: string): void;
}

interface LoggedEvent { name: string; data?: unknown; tMs: number; iso: string }

export async function runTiming(opts: TimingOptions, deps: TimingDeps): Promise<void> {
  let finished = false;
  const fail = (msg: string, code = 1) => {
    if (finished) return;
    finished = true;
    console.error(`[timing] ${msg}`);
    app.exit(code);
  };
  const hardLimit = setTimeout(() => fail(`timeout (no summary within ${opts.seconds + 40} s)`, 2), (opts.seconds + 40) * 1000);
  try {
    await deps.prepare();
    const list = deps.descriptors();
    const picked = resolveDisplayArg(opts.display, list, deps.autoDisplayId());
    if (typeof picked === 'string') return fail(picked, 2);
    const display = screen.getAllDisplays().find((d) => d.id === picked.id);
    if (!display) return fail('display vanished', 1);
    console.log(`[timing] display ${picked.id} "${picked.label}" ${picked.pixels.width}x${picked.pixels.height} @ ${picked.refreshRate} Hz (OS) scale ${picked.scaleFactor}`);

    const events: LoggedEvent[] = [];
    let t0 = performance.now();
    ipcMain.handle(CH.displayInfo, () => picked);
    ipcMain.on(CH.log, (_e, event, data) => {
      events.push({ name: String(event), ...(data === undefined ? {} : { data }), tMs: Math.round((performance.now() - t0) * 1000) / 1000, iso: new Date().toISOString() });
      console.log(`[test] ${String(event)}`, data === undefined ? '' : JSON.stringify(data));
      if (event === 'shot-flash-refused') fail(`test "${String(data)}" shows a photosensitivity gate; re-run with --accept-flash to pre-accept it`, 3);
      if (event === 'unknown-test') fail(`unknown test "${String(data)}"`, 2);
      if (event === 'mount-error') fail(`mount error: ${String(data)}`, 4);
    });

    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      show: false,
      backgroundColor: '#000000',
      autoHideMenuBar: true,
      title: 'GGXR Test (timing)',
      webPreferences: { ...deps.secureWebPrefs, backgroundThrottling: false },
    });
    deps.hardenWebContents(win.webContents, deps.rendererDir);
    win.on('closed', () => fail('test window closed before the run finished', 5));

    const hostReady = new Promise<void>((res) => { ipcMain.once(CH.hostReady, (e) => { if (e.sender === win.webContents) res(); }); });
    const rendered = new Promise<void>((res) => { ipcMain.once(CH.rendered, (e) => { if (e.sender === win.webContents) res(); }); });
    const done = new Promise<TimingSummary>((res) => { ipcMain.once(CH.timingDone, (e, s: TimingSummary) => { if (e.sender === win.webContents) res(s); }); });

    const shown = new Promise<void>((res) => win.once('ready-to-show', () => res()));
    await win.loadFile(path.join(deps.rendererDir, 'test.html'));
    await shown;
    win.setBounds(display.bounds);
    win.setFullScreen(true);
    win.show();
    win.moveTop();
    win.focus();
    win.webContents.focus();
    await hostReady;
    await new Promise((r) => setTimeout(r, 700)); // let fullscreen + the compositor settle on this display
    win.moveTop();
    win.focus();
    win.webContents.focus();

    t0 = performance.now();
    const startedIso = new Date().toISOString();
    win.webContents.send(CH.runTest, { testId: opts.test, params: opts.params, display: picked, ...(opts.view ? { view: opts.view } : {}), timing: { acceptFlash: opts.acceptFlash, seconds: opts.seconds } });
    await rendered;
    const summary = await done;

    const result = {
      display: {
        id: picked.id,
        label: picked.label,
        size: { pixels: picked.pixels, bounds: picked.bounds },
        scaleFactor: picked.scaleFactor,
        displayFrequency: picked.refreshRate,
        identity: picked.identity ?? null,
      },
      window: { bounds: win.getBounds(), fullscreen: win.isFullScreen(), focused: win.isFocused(), visible: win.isVisible() },
      test: opts.test,
      params: opts.params,
      seconds: opts.seconds,
      startedAt: startedIso,
      summary: {
        hz: summary.hz, periodMs: summary.periodMs, jitterMs: summary.jitterMs, missed: summary.missed, samples: summary.samples,
        meanMs: summary.meanMs, frames: summary.frames, warmupMs: summary.warmupMs, discardedIntervals: summary.discardedIntervals, missedEvents: summary.missedEvents,
        pacingMismatch: pacingMismatch(summary.hz, picked.refreshRate),
      },
      events,
    };
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, JSON.stringify(result, null, 2));
    console.log(`[timing] wrote ${opts.out}`);
    if (pacingMismatch(summary.hz, picked.refreshRate)) console.warn(`[timing] WARNING: ${pacingMessage(pacingMismatch(summary.hz, picked.refreshRate)!)}`);
    console.log(`[timing] measured ${summary.hz.toFixed(3)} Hz (OS ${picked.refreshRate}, EDID ${picked.identity?.nativeMode?.hz ?? 'n/a'}), jitter ${summary.jitterMs.toFixed(3)} ms, missed ${summary.missed}, samples ${summary.samples}, window focused=${win.isFocused()} fullscreen=${win.isFullScreen()}`);
    clearTimeout(hardLimit);
    finished = true;
    app.exit(0);
  } catch (err) {
    clearTimeout(hardLimit);
    fail(String(err));
  }
}
