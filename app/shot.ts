// SPDX-License-Identifier: GPL-3.0-only
// Headless QA capture mode: `electron . --ggxr-shot=<json>` (driven by scripts/shot.mjs).
import { app, BrowserWindow, ipcMain, screen, type Display, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { CH, type DisplayDescriptor, type QuickPrompt } from './shared';
import { wallMs } from '../core/runner/syncclock';
import { slateTotalMs } from '../core/runner/overlay';
import { withoutPower } from '../core/power/data';
import { fixtureCards, fixtureLan, fixtureMyMedia, fixturePacks, fixtureUpdates, fixtureGpu, withPowerFixture, fixturePlaylists, fixtureProfiles, fixtureModes, fixtureLink } from './shot-fixtures';

export interface ShotOptions {
  test: string;
  width: number;
  height: number;
  dpr: number;
  params: Record<string, unknown>;
  out: string;
  timeoutMs: number;
  acceptFlash: boolean;
  /** Suite view to show. */
  view?: string;
  /** Capture the control panel instead of a test. */
  panel: boolean;
  select?: string;
  popover: string;
  /** Panel screen to capture: shootout | scorecard | lan | quick | fov (with fixture data). */
  screen?: string;
  /** Burned-in overlay on the test: { text, corner, showClock }. */
  overlay?: { text: string; corner: 'tl' | 'tr' | 'bl' | 'br'; showClock: boolean };
  /** Sync slate above the test: { countdownSec, flash, beep, label }. */
  slate?: { flash: boolean; beep: boolean; countdownSec: number; label: string };
  /** Seconds after the slate starts at which to capture (default: 1.5 s after the test starts). */
  slateAt?: number;
  /** Quick check summary modal from this QuickInput fixture (JSON text). */
  quickFixture?: string;
  /** Quick check prompt shown at the bottom of the test window. */
  prompt?: QuickPrompt;
  /** FOV dialog: path of a photo to load, and the tab. */
  fovPhoto?: string;
  fovTab?: string;
  /** Calibration photo: distance from the lens to the screen (mm). */
  fovDist?: number;
  /** Shootout: select the first user playlist (fixture) and open its editor. */
  plUser?: boolean;
  plEdit?: boolean;
  /** Quick check screen at this step (0 = measuring). */
  quickStep?: number;
  /** Pack manager fixture for the Media popover: default | downloading | error | fresh | off. */
  packsFixture?: string;
  /** App update fixture for the Media popover: available | current | unconfigured | off | local | downloading | error. */
  updatesFixture?: string;
  /** Pretend a controller of this layout is connected (xbox | nintendo | playstation) and optionally open the Controller screen. */
  padDemo?: string;
  padRemap?: boolean;
}

export function parseShotArg(argv: readonly string[]): ShotOptions | null {
  const arg = argv.find((a) => a.startsWith('--ggxr-shot='));
  if (!arg) return null;
  const o = JSON.parse(arg.slice('--ggxr-shot='.length));
  return {
    test: String(o.test),
    width: Number(o.width),
    height: Number(o.height),
    dpr: Number(o.dpr) || 1,
    params: o.params && typeof o.params === 'object' ? o.params : {},
    out: String(o.out),
    timeoutMs: Number(o.timeoutMs) || 30000,
    acceptFlash: o.acceptFlash === true,
    ...(typeof o.view === 'string' && o.view ? { view: o.view } : {}),
    panel: o.panel === true,
    ...(typeof o.select === 'string' && o.select ? { select: o.select } : {}),
    popover: typeof o.popover === 'string' ? o.popover : '',
    ...(typeof o.screen === 'string' && o.screen ? { screen: o.screen } : {}),
    ...(o.overlay && typeof o.overlay === 'object' ? { overlay: { text: String(o.overlay.text ?? ''), corner: ['tl', 'tr', 'bl', 'br'].includes(o.overlay.corner) ? o.overlay.corner : 'tl', showClock: o.overlay.showClock !== false } } : {}),
    ...(o.slate && typeof o.slate === 'object' ? { slate: { flash: o.slate.flash !== false, beep: o.slate.beep === true, countdownSec: Number.isFinite(Number(o.slate.countdownSec)) ? Number(o.slate.countdownSec) : 3, label: String(o.slate.label ?? 'GGXR') } } : {}),
    ...(Number.isFinite(Number(o.slateAt)) && o.slateAt !== null && o.slateAt !== undefined ? { slateAt: Number(o.slateAt) } : {}),
    ...(typeof o.quickFixture === 'string' && o.quickFixture ? { quickFixture: o.quickFixture } : {}),
    ...(o.prompt && typeof o.prompt === 'object' ? { prompt: o.prompt } : {}),
    ...(typeof o.fovPhoto === 'string' && o.fovPhoto ? { fovPhoto: o.fovPhoto } : {}),
    ...(typeof o.fovTab === 'string' && o.fovTab ? { fovTab: o.fovTab } : {}),
    ...(Number.isFinite(Number(o.fovDist)) && Number(o.fovDist) > 0 ? { fovDist: Number(o.fovDist) } : {}),
    ...(typeof o.packsFixture === 'string' && o.packsFixture ? { packsFixture: o.packsFixture } : {}),
    ...(typeof o.updatesFixture === 'string' && o.updatesFixture ? { updatesFixture: o.updatesFixture } : {}),
    ...(['xbox', 'nintendo', 'playstation'].includes(o.padDemo) ? { padDemo: o.padDemo as string } : {}),
    ...(o.padRemap === true ? { padRemap: true } : {}),
    plUser: o.plUser === true,
    plEdit: o.plEdit === true,
    ...(Number.isFinite(Number(o.quickStep)) && o.quickStep !== undefined && o.quickStep !== null ? { quickStep: Number(o.quickStep) } : {}),
  };
}

interface ShotDeps {
  rendererDir: string;
  preloadPath: string;
  secureWebPrefs: Record<string, unknown>;
  describe(d: Display): DisplayDescriptor;
  hardenWebContents(c: WebContents, rendererDir: string): void;
  descriptors(): DisplayDescriptor[];
  defaultDisplayId(): number | null;
  mediaInfo(): unknown;
  credits(): unknown;
}

export async function runShot(opts: ShotOptions, deps: ShotDeps): Promise<void> {
  const fail = (msg: string, code = 1) => {
    console.error(`[shot] ${msg}`);
    app.exit(code);
  };
  const timer = setTimeout(() => fail(`timeout after ${opts.timeoutMs} ms`, 2), opts.timeoutMs);
  try {
    // The window is created at physical size and page zoom provides the device scale factor, so sizes
    // beyond what the OS allows at a forced DSF still work. CSS size = width x height, dpr = zoom.
    const pxW = Math.round(opts.width * opts.dpr);
    const pxH = Math.round(opts.height * opts.dpr);
    const win = new BrowserWindow({
      show: false,
      width: pxW,
      height: pxH,
      useContentSize: true,
      frame: false,
      backgroundColor: '#000000',
      webPreferences: { ...deps.secureWebPrefs, offscreen: true, backgroundThrottling: false },
    });
    deps.hardenWebContents(win.webContents, deps.rendererDir);
    win.webContents.setFrameRate(60);
    if (opts.panel) return await panelShot(opts, deps, win, fail, timer);
    win.setContentSize(pxW, pxH);

    const hostReady = new Promise<void>((res) => {
      ipcMain.once(CH.hostReady, (e) => { if (e.sender === win.webContents) res(); });
    });
    const rendered = new Promise<void>((res) => {
      ipcMain.once(CH.rendered, (e) => { if (e.sender === win.webContents) res(); });
    });
    ipcMain.on(CH.log, (_e, event, data) => {
      if (event === 'shot-flash-refused') fail(`test "${String(data)}" shows a photosensitivity gate; re-run with --accept-flash to pre-accept it (shot mode only)`, 3);
    });
    ipcMain.on(CH.log, (_e, event, data) => console.log(`[test] ${String(event)}`, data === undefined ? '' : JSON.stringify(data)));
    ipcMain.handle(CH.displayInfo, () => deps.describe(screen.getPrimaryDisplay()));

    await win.loadFile(path.join(deps.rendererDir, 'test.html'));
    await hostReady;
    win.webContents.setZoomFactor(opts.dpr);
    await new Promise((r) => setTimeout(r, 100));
    const display = deps.describe(screen.getPrimaryDisplay());
    // Report the requested virtual geometry; the page measures its own innerWidth/innerHeight.
    // Overlay / slate: a timed start-at (the cover comes off 1.5 s from now, the slate counts from there).
    const lead = 1500;
    const atWall = wallMs() + lead;
    const slateMs = slateTotalMs(opts.slate);
    const startAt = opts.overlay || opts.slate
      ? { runId: 'shot', atWallMs: atWall, final: true, ...(opts.slate ? { slate: opts.slate } : {}), ...(opts.overlay ? { overlay: opts.overlay } : {}) }
      : undefined;
    let traced: Promise<void> | null = null;
    if (opts.slate) {
      traced = new Promise<void>((res) => {
        const t = setTimeout(res, 20000);
        ipcMain.on(CH.log, (_e, event) => { if (event === 'slate-trace') { clearTimeout(t); res(); } });
      });
    }
    win.webContents.send(CH.runTest, { testId: opts.test, params: opts.params, display, ...(opts.view ? { view: opts.view } : {}), shot: { acceptFlash: opts.acceptFlash }, ...(startAt ? { startAt } : {}) });
    await rendered;
    if (startAt) {
      if (opts.slate && opts.slateAt === undefined) await traced; // the slate logs how many frames were white (must be 2)
      const when = atWall + (opts.slateAt !== undefined ? opts.slateAt * 1000 : slateMs + 1500);
      await new Promise((r) => setTimeout(r, Math.max(0, when - wallMs())));
    }
    if (opts.prompt) { win.webContents.send(CH.testPromptIn, opts.prompt); await new Promise((r) => setTimeout(r, 250)); }
    await new Promise((r) => setTimeout(r, 150)); // let the compositor deliver a final frame
    const img = await win.webContents.capturePage();
    const size = img.getSize();
    const expW = Math.round(opts.width * opts.dpr);
    const expH = Math.round(opts.height * opts.dpr);
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, img.toPNG());
    console.log(`[shot] wrote ${opts.out} ${size.width}x${size.height} (expected ${expW}x${expH})`);
    clearTimeout(timer);
    if (size.width !== expW || size.height !== expH) return fail('captured size does not match size*dpr');
    app.exit(0);
  } catch (err) {
    clearTimeout(timer);
    fail(String(err));
  }
}

/** Panel capture: offscreen control panel with the test list populated; optionally a test selected / the display popover open. */
async function panelShot(opts: ShotOptions, deps: ShotDeps, win: BrowserWindow, fail: (m: string, c?: number) => void, timer: NodeJS.Timeout): Promise<void> {
  ipcMain.handle(CH.listDisplays, () => deps.descriptors());
  ipcMain.handle(CH.defaultDisplay, () => deps.defaultDisplayId());
  ipcMain.handle(CH.mediaInfo, () => deps.mediaInfo());
  ipcMain.handle(CH.credits, () => deps.credits());
  // Pack manager fixture (GGXR_SHOT_PACKS=default|downloading|error|fresh|off); no network, nothing read from the real pack folders.
  const packsFixture = fixturePacks(opts.packsFixture || process.env.GGXR_SHOT_PACKS || 'default', __GGXR_FLAVOR__);
  ipcMain.handle(CH.packsSettings, () => packsFixture.settings);
  ipcMain.handle(CH.packsStatus, () => packsFixture.statuses);
  ipcMain.handle(CH.packsCheck, () => packsFixture.statuses);
  const updatesFixture = fixtureUpdates(opts.updatesFixture || process.env.GGXR_SHOT_UPDATES || 'available');
  ipcMain.handle(CH.updatesState, () => updatesFixture);
  ipcMain.handle(CH.updatesCheck, () => updatesFixture);
  ipcMain.handle(CH.updatesSetEnabled, () => updatesFixture);
  ipcMain.handle(CH.updatesDownload, () => updatesFixture);
  ipcMain.handle(CH.updatesOpenPage, () => false);
  // "My media" fixture: nothing is read from or written to the real folder.
  ipcMain.handle(CH.myMediaState, () => fixtureMyMedia());
  ipcMain.handle(CH.myMediaRescan, () => fixtureMyMedia());
  // Fixture data for the P4 screens (nothing is read from or written to the real user data).
  let cards = fixtureCards();
  // Estimated power fixtures: GGXR_SHOT_POWER=on | gpu | added | old (toggle off, but the saved data contains power) | history | compare.
  const powerFixture = process.env.GGXR_SHOT_POWER || '';
  const powerOn = !!powerFixture && powerFixture !== 'old';
  if (powerFixture) cards = powerOn ? withPowerFixture(cards) : withoutPower(withPowerFixture(cards));
  ipcMain.handle(CH.powerEnabled, () => powerOn);
  ipcMain.handle(CH.powerSetEnabled, () => powerOn);
  ipcMain.handle(CH.powerCheck, () => ({ ok: true, raw: { t: Date.now(), battery: { present: false, acOnline: true, charging: false, discharging: false, maxCapacity: 0, rate: 0, relative: false }, brightness: null } }));
  ipcMain.handle(CH.powerStart, () => 'Shot mode never measures.');
  ipcMain.handle(CH.powerStop, () => undefined);
  ipcMain.handle(CH.powerGpu, () => fixtureGpu());
  ipcMain.handle(CH.playlistsLoad, () => fixturePlaylists());
  ipcMain.handle(CH.playlistsSave, (_e, l) => l);
  ipcMain.handle(CH.scorecardLoad, () => cards);
  ipcMain.handle(CH.scorecardSave, (_e, c) => { cards = c; return c; });
  ipcMain.handle(CH.scorecardAdd, () => cards);
  ipcMain.handle(CH.scorecardExport, () => ({ ok: true, path: 'ggxr-scorecard.csv' }));
  ipcMain.handle(CH.scorecardImport, () => ({ ok: false, cancelled: true, cards }));
  ipcMain.handle(CH.cameraProfilesLoad, () => fixtureProfiles());
  ipcMain.handle(CH.cameraProfilesSave, (_e, l) => l);
  const lanFixture = await fixtureLan();
  ipcMain.handle(CH.lanStatus, () => lanFixture);
  ipcMain.handle(CH.reportSave, () => ({ ok: true }));
  ipcMain.handle(CH.showInFolder, () => true);
  // Fixture mode list and link line so the panel captures show the sections (nothing is ever applied in shot mode).
  const shotDisplay = (id: unknown) => deps.descriptors().find((d) => d.id === id);
  ipcMain.handle(CH.modesList, (_e, id) => fixtureModes(shotDisplay(id)));
  ipcMain.handle(CH.modesApply, () => ({ ok: false, error: 'Shot mode never changes a display.' }));
  ipcMain.handle(CH.linkGet, (_e, id) => fixtureLink(shotDisplay(id)));
  // GGXR_SHOT_GRAPHIC=<png path>: presses Export graphic and keeps what would have been saved.
  ipcMain.handle(CH.saveImage, (_e, _name, b64) => { if (process.env.GGXR_SHOT_GRAPHIC) fs.writeFileSync(process.env.GGXR_SHOT_GRAPHIC, Buffer.from(String(b64), 'base64')); return null; });
  const query: Record<string, string> = {};
  if (opts.select) query.select = opts.select;
  const pop = opts.popover || (opts.screen === 'lan' ? 'lan' : '');
  if (pop) query.popover = pop;
  if (opts.screen) query.screen = opts.screen;
  if (opts.fovDist) query.dist = String(opts.fovDist);
  if (opts.padDemo) query.padDemo = opts.padDemo;
  if (opts.padRemap) query.padRemap = '1';
  if (opts.plUser) query.plUser = '1';
  if (opts.plEdit) query.plEdit = '1';
  if (opts.quickStep !== undefined) query.quickStep = String(opts.quickStep);
  if (opts.quickFixture) query.quickFixture = opts.quickFixture;
  win.webContents.setZoomFactor(opts.dpr);
  await win.loadFile(path.join(deps.rendererDir, 'panel.html'), { query });
  await new Promise((r) => setTimeout(r, 1200)); // module load, displays list, selection
  if (opts.screen === 'fov') {
    const photo = opts.fovPhoto ? fs.readFileSync(opts.fovPhoto).toString('base64') : '';
    await win.webContents.executeJavaScript(`window.__ggxrQa && window.__ggxrQa.fov(${JSON.stringify(opts.fovTab ?? 'measure')}, ${JSON.stringify(photo)})`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  if (opts.screen === 'scorecard' && opts.fovPhoto === undefined) await new Promise((r) => setTimeout(r, 200));
  if (opts.screen === 'scorecard' && powerFixture) {
    const click = powerFixture === 'gpu' ? 'pw-gpu' : powerFixture === 'added' ? 'pw-check' : powerFixture === 'history' || powerFixture === 'compare' ? `sc-tab-${powerFixture}` : '';
    await win.webContents.executeJavaScript(`document.getElementById(${JSON.stringify(click)})?.click(); undefined`);
    await new Promise((r) => setTimeout(r, 400));
    await win.webContents.executeJavaScript(`document.querySelector('.pw')?.scrollIntoView({ block: 'center' }); undefined`);
    if (process.env.GGXR_SHOT_GRAPHIC) {
      await win.webContents.executeJavaScript(`[...document.querySelectorAll('#screen-scorecard button')].find((b) => b.textContent === 'Export graphic')?.click(); undefined`);
      await new Promise((r) => setTimeout(r, 1500));
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  // GGXR_SHOT_MYMEDIA=1: scroll the Media popover to "My media"; =help also opens its help text.
  if (process.env.GGXR_SHOT_MYMEDIA) {
    if (process.env.GGXR_SHOT_MYMEDIA === 'help') await win.webContents.executeJavaScript(`document.querySelector('#mymedia-box .mm-q')?.click(); undefined`);
    await win.webContents.executeJavaScript(`document.getElementById('mymedia-box')?.previousElementSibling?.scrollIntoView({ block: 'start' }); undefined`);
    await new Promise((r) => setTimeout(r, 300));
  }
  const img = await win.webContents.capturePage();
  const size = img.getSize();
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, img.toPNG());
  console.log(`[shot] wrote ${opts.out} ${size.width}x${size.height} (panel)`);
  clearTimeout(timer);
  const expW = Math.round(opts.width * opts.dpr);
  const expH = Math.round(opts.height * opts.dpr);
  if (size.width !== expW || size.height !== expH) return fail('captured size does not match size*dpr');
  app.exit(0);
}
