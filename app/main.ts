// SPDX-License-Identifier: GPL-3.0-only
import { resolveRef } from '../core/tests/aliases';
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, protocol, powerSaveBlocker, screen, shell, type Display, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DeviceScorecard, DisplayIdentity, Gesture, SyncRun } from '../core/types';
import { wallMs } from '../core/runner/syncclock';
import { CH, GESTURES, type DisplayDescriptor, type HzReport, type RunTestPayload } from './shared';
import { LanController, type LocalTest } from './lan/controller';
import { parseLanAuto, runLanAuto } from './lan/auto';
import { isGesture, parseRemoteState } from './lan/protocol';
import { resolveDisplayArg } from './timing';
import { describeDisplay, pickDefaultDisplay } from './displays';
import { markTouch } from '../core/tests/touch';
import { hardenSession, hardenWebContents } from './security';
import { parseShotArg, runShot } from './shot';
import { parseTimingArg, runTiming } from './timing';
import { readEdids } from './edid-reader';
import { matchIdentities, type MatchCandidate } from './display-match';
import { boundsVisible, centreOn, parseWindowState, restorableBounds, type Rect } from './window-state';
import { MediaState } from './media-state';
import { registerMyMediaIpc } from './my-media-ipc';
import { MY_MEDIA_DIR } from '../core/media/mymedia';
import { handleMediaRequest, MEDIA_SCHEME } from './media-protocol';
import { emptyStore, parseStore, upsertDevice, type DeviceStore } from './devices';
import { ListStore, isInside, readJsonFile, writeJsonAtomic } from './stores';
import { PowerCardStore } from '../core/power/store';
import { PowerMonitor, nvidiaSmiPath, otherGpuNames, patternUrl, PATTERN_COLOUR, spawnLines } from './power';
import { friendlyName } from './display-name';
import { parsePlaylists } from '../core/ui/playlist';
import { ScoreIngestor, addEntry, cardsToJson, devicesCsv, entriesCsv, mergeCards, parseCards, parseCardsText, parseEntry, type TargetInfo } from '../core/ui/scorecard';
import { parseProfiles } from '../core/ui/fovphoto';
import { parseQaArg, QaRecorder } from './qa';
import { tamperPack } from './qa-packs';
import { normalizeFlavor } from '../core/flavor';
import { packTargetDir } from './dist/util';
import { readPackList } from './dist/finalize';
import { APP_DATA_FOLDER, planDataPaths } from './portable';
import { resolveDist } from './dist/config';
import { createHttp } from './dist/http';
import { isAllowedUrl } from './dist/allowlist';
import { planInstallRoot, type InstallRoot } from './dist/location';
import { PackManager } from './dist/manager';
import { UpdateController, pickUpdateMode, type NsisDriver } from './dist/update';
import type { Flavor } from '../core/types';
import { readDevices, applyMode, revertDevice } from './display-modes';
import { dedupeModes, findListedMode, matchDevice, ROTATED_ERROR, sameMode, type PhysRect } from './display-modes-logic';
import { ModeController, type ModeDriver } from './mode-controller';
import { readLinks } from './display-link';
import { decodePng, safeImageName } from './save-image';
import { Swapper } from './swap-exec';
import { BLOCKS, filingDisplayId, parseBlock, type SwapBlock, type SwapInput } from './swap-logic';
import type { SwapStatus } from './shared';
import type { LinkResult, ModeApplyResult, ModeListResult, ModePrompt, PackActionResult, PackSettings, PackVerifyResult } from './shared';
import { DIST, PUBLIC_PACK_HINT } from './dist/config';
import { firstRunPrompt } from './dist/first-run';

const FLAVOR = __GGXR_FLAVOR__;
const rendererDir = path.join(app.getAppPath(), 'dist', 'renderer');
const preloadPath = path.join(__dirname, 'preload.cjs');

const shotOpts = parseShotArg(process.argv);
const timingOpts = parseTimingArg(process.argv);
const lanAuto = parseLanAuto(process.argv);

// Zip build (portable.flag next to the exe) and the public single-file exe: keep all data in <exe dir>\data, where the
// exe dir of the single-file exe is PORTABLE_EXECUTABLE_DIR, not its temp unpack folder. Must run before anything reads userData.
// The local-media single-file exe keeps the usual %APPDATA% folder unless a portable.flag sits next to it.
const dataPlan = planDataPaths(process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath), undefined,
  { alwaysPortable: FLAVOR === 'public' && !!process.env.PORTABLE_EXECUTABLE_DIR });
app.setPath('userData', dataPlan.userData ?? path.join(app.getPath('appData'), APP_DATA_FOLDER));
if (dataPlan.mode === 'portable') console.log(`[ggxr] portable: data in ${dataPlan.userData}`);
if (dataPlan.mode === 'fallback') console.warn(`[ggxr] portable flag found but ${dataPlan.reason}; using ${app.getPath('userData')} and Documents\\GGXR Reports instead`);

// --instance=<name>: skip the single-instance lock and use userData/<name>, so two apps can run on one PC (sync tests).
const instanceArg = process.argv.find((a) => a.startsWith('--instance='));
const instanceName = instanceArg ? instanceArg.slice('--instance='.length).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) : '';
if (instanceName) app.setPath('userData', path.join(app.getPath('userData'), instanceName));

// --- command line switches (must be set before ready) ---
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.argv.includes('--no-vsync') || process.env.GGXR_NO_VSYNC === '1') {
  // Explicit opt-in only: uncapped frame rate for latency / throughput experiments.
  app.commandLine.appendSwitch('disable-gpu-vsync');
  app.commandLine.appendSwitch('disable-frame-rate-limit');
}
if (shotOpts) {
  app.commandLine.appendSwitch('force-color-profile', 'srgb');
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
}

// ggxr-media:// serves files only from the active pack and the user's own-media folders (see media-protocol.ts).
protocol.registerSchemesAsPrivileged([
  { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
]);

let media: MediaState;
let packs: PackManager;
let updates: UpdateController;

// Pack downloads (P4.5). The loopback override is for QA only; see app/dist/config.ts.
const distCfg = resolveDist(process.argv);
for (const w of distCfg.warnings) console.warn(`[dist] ${w}`);
let installRootPlan: InstallRoot | null = null;
const installRoot = (): InstallRoot => (installRootPlan ??= planInstallRoot({
  exeDir: process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath),
  userData: app.getPath('userData'),
  packaged: app.isPackaged,
  portableData: dataPlan.mode === 'portable',
}));
let lan: LanController | null = null;
let localRunSeq = 0;

let playlistStore: ListStore<ReturnType<typeof parsePlaylists>[number]>;
let scorecardStore: PowerCardStore;
let power: PowerMonitor | null = null;
let profileStore: ListStore<ReturnType<typeof parseProfiles>[number]>;
let ingestor: ScoreIngestor | null = null;
let lastRunTestId: string | undefined;
const qaOpts = parseQaArg(process.argv);
// A QA run keeps its playlists / scorecard in its own folder, never in the real user data.
if (qaOpts) app.setPath('userData', path.join(app.getPath('userData'), 'qa-run'));
let qaHook: ((from: 'panel' | 'test', event: string, data: unknown) => void) | null = null;

let panelWin: BrowserWindow | null = null;
let testWin: BrowserWindow | null = null;
/** Id of the display the test window was last placed on (the window's own bounds can lag during a mode change). */
let testDisplayId: number | null = null;
let hostReady = false;
// Swap displays: what the panel and the test window say they are busy with (main adds its own reasons).
let panelSwap: { target: number | null; blocks: SwapBlock[] } = { target: null, blocks: [] };
let testSwapBlock: SwapBlock | null = null;
let lanStarting = 0;
/** While a swap moves the test window: the display it is leaving (results are still filed there). */
let swappingFrom: number | null = null;
let pendingRun: RunTestPayload | null = null;

const secureWebPrefs = {
  preload: preloadPath,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  spellcheck: false,
} as const;

// --- display identity (EDID) -------------------------------------------------------------------------------------
let edidCandidates: MatchCandidate[] = [];

function plainDescriptors(): DisplayDescriptor[] {
  const primaryId = screen.getPrimaryDisplay().id;
  return markTouch(screen.getAllDisplays().map((d, i) => describeDisplay(d, i, primaryId)));
}

function allDescriptors(): DisplayDescriptor[] {
  const plain = plainDescriptors();
  if (edidCandidates.length === 0) return plain;
  const ids = matchIdentities(
    plain.map((d) => ({ id: d.id, label: d.label, pixels: d.pixels, internal: d.internal })),
    edidCandidates,
  );
  return plain.map((d) => { const identity = ids.get(d.id); return identity ? { ...d, identity } : d; });
}

function defaultDisplayId(): number | null {
  return pickDefaultDisplay(allDescriptors(), screen.getPrimaryDisplay().id);
}

function findDisplay(id: number | null | undefined): Display {
  const all = screen.getAllDisplays();
  const hit = id == null ? undefined : all.find((d) => d.id === id);
  if (hit) return hit;
  const def = defaultDisplayId();
  return all.find((d) => d.id === def) ?? screen.getPrimaryDisplay();
}

function describe(d: Display): DisplayDescriptor {
  return allDescriptors().find((x) => x.id === d.id) ?? describeDisplay(d, 0, screen.getPrimaryDisplay().id);
}

function saveDevices(identities: DisplayIdentity[]): void {
  try {
    const file = path.join(app.getPath('userData'), 'devices.json');
    let store: DeviceStore = emptyStore();
    try { store = parseStore(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
    const now = new Date().toISOString();
    for (const id of identities) store = upsertDevice(store, id, now);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(store, null, 2));
  } catch (err) {
    console.warn('[devices] could not save devices.json:', String(err));
  }
}

// "Identities ready": resolves after the first refreshIdentities finished (success or failure). Never rejects.
let identitiesDone = false;
let markIdentitiesDone: () => void = () => {};
const identitiesReady = new Promise<void>((res) => { markIdentitiesDone = () => { identitiesDone = true; res(); }; });
const IDENTITY_WAIT_MS = 3000;
async function waitIdentities(timeoutMs = IDENTITY_WAIT_MS): Promise<DisplayDescriptor[]> {
  if (!identitiesDone) await Promise.race([identitiesReady, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
  return allDescriptors();
}

let identityBusy = false;
let identityAgain = false;
/** Async, never blocks window creation; on failure identities are simply missing. */
async function refreshIdentities(): Promise<void> {
  if (identityBusy) { identityAgain = true; return; }
  identityBusy = true;
  try {
    edidCandidates = await readEdids();
    const matched = [...new Set(allDescriptors().flatMap((d) => (d.identity ? [d.identity] : [])))];
    saveDevices(matched);
    panelWin?.webContents.send(CH.displaysChanged, allDescriptors());
  } finally {
    markIdentitiesDone();
    identityBusy = false;
    if (identityAgain) { identityAgain = false; void refreshIdentities(); }
  }
}

const PANEL_W = 1100;
const PANEL_H = 750;
const windowStateFile = (): string => path.join(app.getPath('userData'), 'window-state.json');
const displayAreas = (): Rect[] => screen.getAllDisplays().map((d) => ({ ...d.workArea }));

function savePanelState(): void {
  const win = panelWin;
  if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
  try {
    fs.mkdirSync(path.dirname(windowStateFile()), { recursive: true });
    fs.writeFileSync(windowStateFile(), JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }));
  } catch { /* best effort */ }
}

/** Bring the panel to the front (second launch of the exe): restore, re-centre if stranded off-screen, raise, focus. */
function bringPanelForward(): void {
  const win = panelWin;
  if (!win || win.isDestroyed()) { createPanel(); return; }
  if (win.isMinimized()) win.restore();
  if (!win.isMaximized() && !win.isFullScreen() && !boundsVisible(win.getBounds(), displayAreas())) {
    const b = win.getBounds();
    win.setBounds(centreOn(screen.getPrimaryDisplay().workArea, b.width || PANEL_W, b.height || PANEL_H));
  }
  win.show();
  win.focus();
  win.moveTop();
  if (!win.isFocused()) {
    // Windows can refuse to raise a window for a background process: a brief always-on-top pulse still puts it on top.
    win.setAlwaysOnTop(true);
    win.focus();
    setTimeout(() => { if (!win.isDestroyed()) win.setAlwaysOnTop(false); }, 300);
  }
}

function createPanel(query?: Record<string, string>): void {
  const primary = screen.getPrimaryDisplay();
  const saved = parseWindowState((() => { try { return fs.readFileSync(windowStateFile(), 'utf8'); } catch { return null; } })());
  const restored = restorableBounds(saved, displayAreas());
  const initial = restored ?? centreOn(primary.workArea, PANEL_W, PANEL_H);
  panelWin = new BrowserWindow({
    x: initial.x,
    y: initial.y,
    width: initial.width,
    height: initial.height,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: '#14161a',
    title: `HPDL, ${FLAVOR === 'local' ? 'local-media' : FLAVOR} build`,
    show: false,
    webPreferences: { ...secureWebPrefs, ...(query?.qa ? { offscreen: true } : {}) },
  });
  hardenWebContents(panelWin.webContents, rendererDir);
  if (restored && saved.maximized) panelWin.maximize();
  panelWin.once('ready-to-show', () => { if (!query?.qa) panelWin?.show(); });
  let saveTimer: NodeJS.Timeout | undefined;
  const scheduleSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(savePanelState, 400); };
  panelWin.on('resize', scheduleSave);
  panelWin.on('move', scheduleSave);
  panelWin.on('move', () => pushSwapStatus());
  panelWin.on('maximize', scheduleSave);
  panelWin.on('unmaximize', scheduleSave);
  panelWin.on('close', () => { clearTimeout(saveTimer); savePanelState(); });
  panelWin.on('closed', () => {
    panelWin = null;
    endPowerSession();
    testWin?.close();
    app.quit();
  });
  swapShortcut(panelWin, 'panel');
  panelWin.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) {
      panelWin?.webContents.toggleDevTools();
    }
  });
  void panelWin.loadFile(path.join(rendererDir, 'panel.html'), query ? { query } : undefined);
}

function placeFullscreen(win: BrowserWindow, display: Display): void {
  if (win.isFullScreen()) win.setFullScreen(false);
  win.setBounds(display.bounds);
  win.setFullScreen(true);
}

function openTestWindow(display: Display): BrowserWindow {
  testDisplayId = display.id;
  if (testWin && !testWin.isDestroyed()) {
    placeFullscreen(testWin, display);
    testWin.focus();
    pushSwapStatus();
    return testWin;
  }
  hostReady = false;
  const win = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: qaOpts ? qaOpts.width : display.bounds.width,
    height: qaOpts ? qaOpts.height : display.bounds.height,
    frame: false,
    show: false,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    kiosk: false,
    simpleFullscreen: false,
    title: 'HPDL Test',
    // QA playlist run: an offscreen window at a fixed size, so nothing takes over a real display.
    webPreferences: { ...secureWebPrefs, backgroundThrottling: false, ...(qaOpts ? { offscreen: true } : {}) },
  });
  if (qaOpts) win.webContents.setFrameRate(60);
  testWin = win;
  testSwapBlock = null;
  // No pinch zoom on touch screens.
  win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => { /* window closed early */ });
  hardenWebContents(win.webContents, rendererDir);
  swapShortcut(win, 'test');
  win.once('ready-to-show', () => {
    if (qaOpts) return;
    placeFullscreen(win, display);
    win.show();
    win.focus();
  });
  win.on('closed', () => {
    if (testWin === win) { testWin = null; testDisplayId = null; }
    hostReady = false;
    void modeCtl?.revertPending('window-closed');
    pendingRun = null;
    testSwapBlock = null;
    pushSwapStatus();
    ingestor?.flush();
    ingestor = null;
    panelWin?.webContents.send(CH.testClosed);
    panelWin?.webContents.send(CH.measuredHz, null);
    lan?.localClosed();
  });
  void win.loadFile(path.join(rendererDir, 'test.html'));
  return win;
}

function sendRun(payload: RunTestPayload): void {
  if (!testWin || testWin.isDestroyed()) return;
  { const ref = resolveRef(payload); lastRunTestId = ref.view ?? ref.testId; }
  if (qaOpts) payload = { ...payload, trace: true };
  if (hostReady) testWin.webContents.send(CH.runTest, payload);
  else pendingRun = payload;
}

function fromPanel(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return !!panelWin && e.sender === panelWin.webContents;
}
function fromTest(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return !!testWin && e.sender === testWin.webContents;
}
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

async function pickFolder(title: string): Promise<string | null> {
  const opts = { title, properties: ['openDirectory' as const] };
  const r = panelWin && !panelWin.isDestroyed() ? await dialog.showOpenDialog(panelWin, opts) : await dialog.showOpenDialog(opts);
  return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
}

function registerMediaItemsIpc(): void {
  ipcMain.handle(CH.mediaItems, async () => { await media.ready(); return media.rendererItems(); });
}

/** electron-updater (installed Windows build only). It makes its own requests in its own session partition ("electron-updater"),
 *  never the default session that hardenSession() locks down. autoDownload and autoInstallOnAppQuit stay off. */
async function createNsisDriver(): Promise<NsisDriver> {
  const { autoUpdater } = await import('electron-updater');
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.setFeedURL(distCfg.base
    ? { provider: 'generic', url: `${distCfg.base}/${distCfg.owner}/${distCfg.appRepo}/releases/latest/download` }
    : { provider: 'github', owner: DIST.owner, repo: DIST.appRepo });
  let onProg: (p: { percent: number; bytesPerSec: number }) => void = () => {};
  autoUpdater.on('download-progress', (p) => onProg({ percent: p.percent, bytesPerSec: p.bytesPerSecond }));
  return {
    async check() {
      const r = await autoUpdater.checkForUpdates();
      if (!r || !r.isUpdateAvailable) return null;
      const n = r.updateInfo.releaseNotes;
      const notes = typeof n === 'string' ? n : Array.isArray(n) ? n.map((x) => x.note ?? '').join(String.fromCharCode(10)) : '';
      return { version: r.updateInfo.version, name: r.updateInfo.releaseName || `Version ${r.updateInfo.version}`, notes };
    },
    async download(cb) { onProg = cb; await autoUpdater.downloadUpdate(); },
    quitAndInstall() { autoUpdater.quitAndInstall(false, true); },
  };
}

function registerUpdatesIpc(): void {
  ipcMain.handle(CH.updatesState, (e) => (fromPanel(e) ? updates.state() : null));
  ipcMain.handle(CH.updatesSetEnabled, (e, on: unknown) => (fromPanel(e) && typeof on === 'boolean' ? updates.setEnabled(on) : updates.state()));
  ipcMain.handle(CH.updatesCheck, async (e) => (fromPanel(e) ? updates.check() : updates.state()));
  ipcMain.handle(CH.updatesDownload, async (e) => (fromPanel(e) ? updates.download() : updates.state()));
  ipcMain.on(CH.updatesInstall, (e) => { if (fromPanel(e)) updates.install(); });
  ipcMain.handle(CH.updatesOpenPage, (e) => (fromPanel(e) ? updates.openPage() : false));
}

const asPack = (v: unknown): Flavor | null => normalizeFlavor(v); // 'private' is still accepted as an alias of 'local'

/** Pack manager IPC: panel only, every argument validated. Nothing here reaches the network while downloads are off. */
function registerPacksIpc(): void {
  const settings = (): PackSettings => ({
    downloadsEnabled: media.downloads().enabled,
    noticeSeen: media.downloads().noticeSeen,
    configured: distCfg.configured,
    flavor: FLAVOR,
    installDir: installRoot().root,
    canCopyFromFolder: true,
    firstRun: firstRunPrompt({
      flavor: FLAVOR, answered: media.mediaPromptDone(), packFound: media.info().packs.length > 0, configured: distCfg.configured,
      hint: PUBLIC_PACK_HINT, installDir: installRoot().root, source: `github.com/${distCfg.owner}/${distCfg.packsRepo}`,
    }),
  });
  const done = (r: { ok: boolean; cancelled?: boolean; error?: string; pack?: Flavor }): PackActionResult => ({ ...r, statuses: packs.all() });
  const bad = (error: string): PackActionResult => ({ ok: false, error, statuses: packs.all() });
  ipcMain.handle(CH.packsSettings, (e) => (fromPanel(e) ? settings() : null));
  ipcMain.handle(CH.packsSetDownloads, (e, on: unknown) => {
    if (fromPanel(e) && typeof on === 'boolean') media.setDownloads(on);
    return settings();
  });
  ipcMain.handle(CH.packsFirstRunDone, (e) => { if (fromPanel(e)) media.setMediaPromptDone(); return settings(); });
  ipcMain.handle(CH.packsStatus, (e) => (fromPanel(e) ? packs.all() : []));
  ipcMain.handle(CH.packsCheck, async (e) => (fromPanel(e) ? packs.check() : []));
  ipcMain.handle(CH.packInstall, async (e, p: unknown): Promise<PackActionResult> => {
    const pack = asPack(p);
    if (!fromPanel(e) || !pack) return bad('bad request');
    return done(await packs.install(pack));
  });
  ipcMain.on(CH.packCancel, (e, p: unknown) => {
    const pack = asPack(p);
    if (fromPanel(e) && pack) packs.cancel(pack);
  });
  ipcMain.handle(CH.packRemove, (e, p: unknown): PackActionResult => {
    const pack = asPack(p);
    if (!fromPanel(e) || !pack) return bad('bad request');
    try { return done(packs.remove(pack)); } catch (err) { return bad(String((err as Error).message)); }
  });
  ipcMain.handle(CH.packVerify, async (e, p: unknown): Promise<PackVerifyResult> => {
    const pack = asPack(p);
    if (!fromPanel(e) || !pack) return { ...bad('bad request'), checked: 0, bad: [] };
    try {
      const r = await packs.verify(pack);
      const { result, ...rest } = r;
      return { ...done(rest), checked: result?.checked ?? 0, bad: result?.bad ?? [] };
    } catch (err) { return { ...bad(String((err as Error).message)), checked: 0, bad: [] }; }
  });
  ipcMain.handle(CH.packCopyFromFolder, async (e): Promise<PackActionResult> => {
    if (!fromPanel(e)) return bad('bad request');
    if (FLAVOR !== 'local') return bad("Copy from folder isn't available in the public build");
    const dir = await pickFolder('Choose a folder that holds a media pack');
    if (!dir) return { ok: false, cancelled: true, statuses: packs.all() };
    return done(await packs.copyFromFolder(dir));
  });
}

function registerIpc(): void {
  ipcMain.handle(CH.mediaInfo, (e) => (fromPanel(e) ? media.info() : null));
  ipcMain.handle(CH.credits, (e) => (fromPanel(e) ? media.credits() : []));
  ipcMain.handle(CH.pickPackFolder, async (e) => {
    if (!fromPanel(e)) return media.info();
    const dir = await pickFolder('Choose the media pack folder (contains manifest.json)');
    if (dir) {
      const err = media.setPackDir(dir);
      if (err) console.warn(`[media] ${err}`);
    }
    return media.info();
  });
  ipcMain.handle(CH.clearPackFolder, (e) => { if (fromPanel(e)) media.clearPackDir(); return media.info(); });
  ipcMain.handle(CH.addOwnFolder, async (e) => {
    if (!fromPanel(e)) return media.info();
    const dir = await pickFolder('Add a folder of your own media (video / audio)');
    if (dir) media.addOwn(dir);
    return media.info();
  });
  ipcMain.handle(CH.removeOwnFolder, (e, p: unknown) => { if (fromPanel(e) && typeof p === 'string') media.removeOwn(p); return media.info(); });
  ipcMain.handle(CH.listDisplays, () => allDescriptors());
  ipcMain.handle(CH.displaysReady, () => waitIdentities());
  ipcMain.handle(CH.defaultDisplay, () => defaultDisplayId());
  ipcMain.handle(CH.displayInfo, (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    return win ? describe(screen.getDisplayMatching(win.getBounds())) : null;
  });
  ipcMain.handle(CH.openTest, (e, displayId: unknown, testId: unknown, params: unknown, extra: unknown) => {
    if (!fromPanel(e) || typeof testId !== 'string' || !isRecord(params)) return false;
    const display = findDisplay(typeof displayId === 'number' ? displayId : null);
    openTestWindow(display);
    const view = isRecord(extra) && typeof extra.view === 'string' ? extra.view : undefined;
    const viewParams = isRecord(extra) && isRecord(extra.viewParams) ? (extra.viewParams as Record<string, Record<string, unknown>>) : undefined;
    // Start-at capability: cover until a wall-clock moment (playlists use it without any peers).
    let startAtWall: number | null = null;
    if (isRecord(extra) && typeof extra.startAtWallMs === 'number' && Number.isFinite(extra.startAtWallMs)) startAtWall = extra.startAtWallMs;
    else if (isRecord(extra) && typeof extra.startInMs === 'number' && Number.isFinite(extra.startInMs)) startAtWall = wallMs() + Math.max(0, Math.min(60_000, extra.startInMs));
    const startAt = startAtWall === null ? undefined : { runId: `local-${Date.now().toString(36)}-${++localRunSeq}`, atWallMs: startAtWall, final: true };
    sendRun({ testId, params, display: describe(display), ...(view ? { view } : {}), ...(viewParams ? { viewParams } : {}), ...(startAt ? { startAt } : {}) });
    return true;
  });
  ipcMain.on(CH.setView, (e, view: unknown) => {
    if (!fromPanel(e) || typeof view !== 'string') return;
    if (testWin && !testWin.isDestroyed() && hostReady) testWin.webContents.send(CH.setViewIn, view);
    lan?.relay({ t: 'view', view });
  });
  ipcMain.on(CH.viewChanged, (e, suite: unknown, view: unknown) => {
    if (!fromTest(e) || typeof suite !== 'string' || typeof view !== 'string') return;
    panelWin?.webContents.send(CH.viewChangedToPanel, { suite, view });
  });
  ipcMain.on(CH.updateParams, (e, params: unknown) => {
    if (!fromPanel(e) || !isRecord(params)) return;
    if (testWin && !testWin.isDestroyed() && hostReady) testWin.webContents.send(CH.params, params);
    lan?.relay({ t: 'params', params });
  });
  ipcMain.on(CH.gestureOut, (e, g: unknown) => {
    if (!fromPanel(e) || typeof g !== 'string' || !(GESTURES as readonly string[]).includes(g)) return;
    if (testWin && !testWin.isDestroyed() && hostReady) testWin.webContents.send(CH.gestureIn, g);
    lan?.relay({ t: 'gesture', gesture: g as Gesture });
  });
  ipcMain.on(CH.closeTest, (e) => {
    if (!fromPanel(e) && !fromTest(e)) return;
    if (testWin && !testWin.isDestroyed()) testWin.close();
  });
  ipcMain.on(CH.hostReady, (e) => {
    if (!fromTest(e)) return;
    hostReady = true;
    syncPrompts();
    if (pendingRun) {
      testWin?.webContents.send(CH.runTest, pendingRun);
      pendingRun = null;
    }
  });
  ipcMain.on(CH.padNav, (e, delta: unknown) => {
    if (!fromTest(e) || (delta !== 1 && delta !== -1 && delta !== 0)) return;
    if (delta === 0 && panelWin && !panelWin.isDestroyed()) { if (panelWin.isMinimized()) panelWin.restore(); panelWin.show(); panelWin.focus(); }
    panelWin?.webContents.send(CH.padNavToPanel, delta);
  });
  ipcMain.on(CH.hz, (e, r: unknown) => {
    if (!fromTest(e) || !testWin || testWin.isDestroyed() || !isRecord(r)) return;
    const num = (k: string) => (typeof r[k] === 'number' && Number.isFinite(r[k]) ? (r[k] as number) : 0);
    const rep: HzReport = { hz: num('hz'), periodMs: num('periodMs'), jitterMs: num('jitterMs'), missed: num('missed'), samples: num('samples') };
    const pm = r.pacingMismatch;
    if (isRecord(pm) && typeof pm.measuredHz === 'number' && typeof pm.displayHz === 'number') rep.pacingMismatch = { measuredHz: pm.measuredHz, displayHz: pm.displayHz };
    const displayId = screen.getDisplayMatching(testWin.getBounds()).id;
    panelWin?.webContents.send(CH.measuredHz, { ...rep, displayId });
  });
  ipcMain.on(CH.log, (e, event: unknown, data: unknown) => {
    if (!fromTest(e) && !fromPanel(e)) return;
    console.log(`[test] ${String(event)}`, data === undefined ? '' : JSON.stringify(data));
    if (typeof event !== 'string') return;
    qaHook?.(fromPanel(e) ? 'panel' : 'test', event, data);
    if (fromPanel(e)) return;
    if (FORWARDED_EVENTS.test(event)) panelWin?.webContents.send(CH.testLogToPanel, { event, data });
    ingestor ??= new ScoreIngestor({
      file: (entry) => { fileEntry(null, entry, true); },
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    });
    ingestor.push({ event, data }, lastRunTestId);
  });
  registerShootoutIpc();
}

/** Test-window events the panel wants to see (display facts, slate timing). */
const FORWARDED_EVENTS = /^(mounted|slate|slate-trace|slate-missed|slate-beep)$/;

function targetOf(d: DisplayDescriptor): TargetInfo {
  return { label: d.label, pixels: d.pixels, ...(d.identity ? { identity: d.identity } : {}), name: friendlyName(d.label, d.identity) };
}

/** File one entry under the device of `displayId` (null = the display the test window is on, else the default one). */
function fileEntry(displayId: number | null, entry: ReturnType<typeof parseEntry>, fromTestWindow = false): DeviceScorecard[] {
  if (!entry) return scorecardStore.load();
  let display: Display;
  if (displayId === null && fromTestWindow && testWin && !testWin.isDestroyed()) display = findDisplay(filingDisplayId({ swappingFrom, actualId: screen.getDisplayMatching(testWin.getBounds()).id }));
  else display = findDisplay(displayId);
  const cards = addEntry(scorecardStore.load(), targetOf(describe(display)), entry);
  scorecardStore.set(cards);
  panelWin?.webContents.send(CH.scorecardChanged, cards);
  return cards;
}

// QA runs: userData/reports (inside qa-run). Zip build: <exe dir>\data\reports. Installed: Documents\GGXR Reports.
const reportsDir = (): string => (qaOpts ? path.join(app.getPath('userData'), 'reports') : dataPlan.reportsDir ?? path.join(app.getPath('documents'), 'GGXR Reports'));

function registerShootoutIpc(): void {
  ipcMain.handle(CH.playlistsLoad, (e) => (fromPanel(e) ? playlistStore.load() : []));
  ipcMain.handle(CH.playlistsSave, (e, list: unknown) => (fromPanel(e) ? playlistStore.save(list) : []));
  ipcMain.handle(CH.scorecardLoad, (e) => (fromPanel(e) ? scorecardStore.load() : []));
  ipcMain.handle(CH.scorecardSave, (e, cards: unknown) => (fromPanel(e) ? scorecardStore.save(parseCards(cards)) : []));
  ipcMain.handle(CH.scorecardAdd, (e, displayId: unknown, entry: unknown) => {
    if (!fromPanel(e)) return [];
    return fileEntry(typeof displayId === 'number' ? displayId : null, parseEntry(entry));
  });
  ipcMain.handle(CH.scorecardExport, async (e, kind: unknown) => {
    if (!fromPanel(e) || !panelWin) return { ok: false, error: 'not allowed' };
    const k = kind === 'devices-csv' || kind === 'entries-csv' || kind === 'json' ? kind : null;
    if (!k) return { ok: false, error: 'bad request' };
    const cards = scorecardStore.load();
    const stamp = new Date().toISOString().slice(0, 10);
    const names = { 'devices-csv': `ggxr-scorecard-devices ${stamp}.csv`, 'entries-csv': `ggxr-scorecard-entries ${stamp}.csv`, json: `ggxr-scorecard ${stamp}.json` } as const;
    const r = await dialog.showSaveDialog(panelWin, {
      title: 'Export scorecard',
      defaultPath: path.join(dataPlan.reportsDir ?? app.getPath('documents'), names[k]),
      filters: k === 'json' ? [{ name: 'JSON', extensions: ['json'] }] : [{ name: 'CSV (Excel)', extensions: ['csv'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, cancelled: true };
    try {
      const text = k === 'json' ? cardsToJson(cards) : '﻿' + (k === 'devices-csv' ? devicesCsv(cards, !!power?.enabled) : entriesCsv(cards));
      fs.writeFileSync(r.filePath, text, 'utf8');
      return { ok: true, path: r.filePath };
    } catch (err) { return { ok: false, error: String(err) }; }
  });
  ipcMain.handle(CH.scorecardImport, async (e) => {
    if (!fromPanel(e) || !panelWin) return { ok: false, error: 'not allowed', cards: [] };
    const r = await dialog.showOpenDialog(panelWin, { title: 'Import scorecard (JSON)', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled || r.filePaths.length === 0) return { ok: false, cancelled: true, cards: scorecardStore.load() };
    try {
      if (fs.statSync(r.filePaths[0]).size > 20_000_000) return { ok: false, error: 'The file is too big.', cards: scorecardStore.load() };
      const incoming = parseCardsText(fs.readFileSync(r.filePaths[0], 'utf8'));
      if (incoming.length === 0) return { ok: false, error: 'No scorecards found in that file.', cards: scorecardStore.load() };
      const count = (cs: DeviceScorecard[]): number => cs.reduce((n, c) => n + c.entries.length, 0);
      const before = count(scorecardStore.load());
      // Read back through the store: with estimated power off, imported power entries stay out of sight.
      const merged = scorecardStore.save(mergeCards(scorecardStore.load(), incoming));
      panelWin.webContents.send(CH.scorecardChanged, merged);
      return { ok: true, added: count(merged) - before, cards: merged };
    } catch (err) { return { ok: false, error: String(err), cards: scorecardStore.load() }; }
  });
  ipcMain.handle(CH.cameraProfilesLoad, (e) => (fromPanel(e) ? profileStore.load() : []));
  ipcMain.handle(CH.cameraProfilesSave, (e, list: unknown) => (fromPanel(e) ? profileStore.save(list) : []));
  ipcMain.on(CH.testPrompt, (e, p: unknown) => {
    if (!fromPanel(e)) return;
    if (p === null) { toTest(CH.testPromptIn, null); return; }
    if (!isRecord(p) || typeof p.question !== 'string' || !Array.isArray(p.options)) return;
    toTest(CH.testPromptIn, p);
  });
  ipcMain.on(CH.promptAnswer, (e, key: unknown) => {
    if (!fromTest(e) || typeof key !== 'string' || key.length > 20) return;
    panelWin?.webContents.send(CH.promptAnswerToPanel, key);
  });
  ipcMain.handle(CH.reportSave, (e, r: unknown) => {
    if (!fromPanel(e) || !isRecord(r) || typeof r.html !== 'string' || typeof r.json !== 'string') return { ok: false, error: 'bad request' };
    try {
      const dir = reportsDir();
      fs.mkdirSync(dir, { recursive: true });
      const stemRaw = typeof r.stem === 'string' ? r.stem : 'quick check';
      const stem = stemRaw.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/\.+$/g, '').trim().slice(0, 100) || 'quick check';
      const htmlPath = path.join(dir, `${stem}.html`);
      const jsonPath = path.join(dir, `${stem}.json`);
      fs.writeFileSync(htmlPath, r.html, 'utf8');
      fs.writeFileSync(jsonPath, r.json, 'utf8');
      return { ok: true, dir, htmlPath, jsonPath };
    } catch (err) { return { ok: false, error: String(err) }; }
  });
  ipcMain.handle(CH.showInFolder, async (e, p: unknown) => {
    if (!fromPanel(e) || typeof p !== 'string') return false;
    if (!isInside(reportsDir(), p) && !isInside(app.getPath('userData'), p)) return false;
    try {
      if (!fs.existsSync(p)) return false;
      if (fs.statSync(p).isDirectory()) return (await shell.openPath(p)) === '';
      shell.showItemInFolder(p);
      return true;
    } catch { return false; }
  });
}

// --- display mode switch (P4.8 A1), link info, saveImage -------------------------------------------------------------------
const MODE_HOTKEY = 'CommandOrControl+Shift+F12';
let hotkeyOn = false;
const activePrompts = new Map<number, ModePrompt>();
const modeWins = new Map<number, BrowserWindow>();
let modeCtl: ModeController | null = null;

function physRect(d: Display): PhysRect {
  const w = Math.round(d.bounds.width * d.scaleFactor);
  const h = Math.round(d.bounds.height * d.scaleFactor);
  try {
    const p = screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y });
    return { x: Math.round(p.x), y: Math.round(p.y), w, h };
  } catch {
    return { x: Math.round(d.bounds.x * d.scaleFactor), y: Math.round(d.bounds.y * d.scaleFactor), w, h };
  }
}

function setHotkey(on: boolean): void {
  if (on === hotkeyOn) return;
  if (on) {
    try {
      hotkeyOn = globalShortcut.register(MODE_HOTKEY, () => { void modeCtl?.revertAll('hotkey'); });
      if (!hotkeyOn) console.warn(`[modes] could not register ${MODE_HOTKEY} (another app holds it)`);
    } catch (err) { console.warn('[modes] hotkey failed:', String(err)); hotkeyOn = false; }
  } else {
    try { globalShortcut.unregister(MODE_HOTKEY); } catch { /* already gone */ }
    hotkeyOn = false;
  }
}

function displayById(id: number): Display | undefined { return screen.getAllDisplays().find((d) => d.id === id); }
const testIsOn = (id: number): boolean => !!testWin && !testWin.isDestroyed() && testDisplayId === id;
const panelIsOn = (id: number): boolean => !!panelWin && !panelWin.isDestroyed() && screen.getDisplayMatching(panelWin.getBounds()).id === id;

function ensureModeWin(displayId: number): BrowserWindow | null {
  const have = modeWins.get(displayId);
  if (have && !have.isDestroyed()) return have;
  const d = displayById(displayId);
  if (!d) return null;
  // A bare test-window host (no test): it shows only the "Keep this mode?" overlay on a display where no test window is open.
  const win = new BrowserWindow({
    x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
    frame: false, show: false, backgroundColor: '#000000', autoHideMenuBar: true, title: 'HPDL mode prompt',
    webPreferences: { ...secureWebPrefs, backgroundThrottling: false },
  });
  hardenWebContents(win.webContents, rendererDir);
  win.once('ready-to-show', () => { const dd = displayById(displayId); if (dd) placeFullscreen(win, dd); win.show(); win.focus(); });
  win.webContents.on('did-finish-load', () => syncPrompts());
  win.on('closed', () => { if (modeWins.get(displayId) === win) modeWins.delete(displayId); });
  modeWins.set(displayId, win);
  void win.loadFile(path.join(rendererDir, 'test.html'));
  return win;
}

/** Push the running countdowns: the panel always, the test window when it is on that display, else a bare overlay window there. */
function syncPrompts(): void {
  pushSwapStatus();
  const list = [...activePrompts.values()].map((p) => ({ ...p, hotkey: hotkeyOn }));
  if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send(CH.modesPrompt, list[0] ?? null);
  const forTest = list.find((p) => testIsOn(p.displayId)) ?? null;
  if (testWin && !testWin.isDestroyed() && hostReady) testWin.webContents.send(CH.modesPrompt, forTest);
  const wanted = new Set<number>();
  for (const p of list) {
    if (testIsOn(p.displayId) || panelIsOn(p.displayId)) continue; // the test window or the panel itself shows it there
    wanted.add(p.displayId);
    const w = ensureModeWin(p.displayId);
    if (w && !w.isDestroyed() && !w.webContents.isLoading()) w.webContents.send(CH.modesPrompt, p);
  }
  for (const [id, w] of [...modeWins]) if (!wanted.has(id)) { modeWins.delete(id); if (!w.isDestroyed()) w.close(); }
}

/** After a mode change or revert Windows moves the display's bounds: re-fit the test window and any prompt window. */
function refitWindows(displayId: number): void {
  setTimeout(() => {
    const d = displayById(displayId);
    if (!d) return;
    if (testIsOn(displayId) && testWin) placeFullscreen(testWin, d);
    const mw = modeWins.get(displayId);
    if (mw && !mw.isDestroyed()) placeFullscreen(mw, d);
    panelWin?.webContents.send(CH.displaysChanged, allDescriptors());
  }, 900);
}

const modeDriver: ModeDriver = {
  async apply(device, to) {
    const r = await applyMode(device, to);
    return { ok: r.ok, text: r.text, now: r.now };
  },
  async revert(device, expect) {
    let r = await revertDevice(device);
    // The saved (registry) mode is not the mode we started from if another tool changed it dynamically: put that back.
    if (r.ok && r.now && !sameMode(r.now, expect)) {
      const a = await applyMode(device, expect).catch(() => null);
      if (a) r = a;
    }
    return { ok: r.ok, text: r.text, now: r.now };
  },
};

function createModeController(): ModeController | null {
  if (process.platform !== 'win32') return null;
  return new ModeController(modeDriver, {
    prompt: (id, p) => { if (p) activePrompts.set(id, p); else activePrompts.delete(id); syncPrompts(); },
    outcome: (o) => { panelWin?.webContents.send(CH.modesOutcome, o); },
    changed: (n) => setHotkey(n > 0),
    refit: refitWindows,
  }, { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) });
}

async function listModesFor(displayId: number): Promise<ModeListResult> {
  if (process.platform !== 'win32') return { supported: false, modes: [] };
  const display = displayById(displayId);
  if (!display) return { supported: false, error: 'That display is not connected any more.', modes: [] };
  try {
    const devices = await readDevices();
    const known = modeCtl?.device(displayId);
    const hit = known ? devices.find((d) => d.name === known) : undefined;
    const m = hit ? { ok: true as const, device: hit } : matchDevice(devices, physRect(display), screen.getAllDisplays().length);
    if (!m.ok) return { supported: false, error: m.error, modes: [] };
    if (m.device.orient !== 0) return { supported: false, error: ROTATED_ERROR, modes: [] };
    const original = modeCtl?.original(displayId);
    return {
      supported: true, device: m.device.name,
      current: { w: m.device.w, h: m.device.h, hz: m.device.hz, bpp: m.device.bpp },
      modes: dedupeModes(m.device.modes),
      ...(original ? { original } : {}),
      ...(modeCtl?.isPending(displayId) ? { pending: true } : {}),
    };
  } catch (err) {
    return { supported: false, error: `Could not read the display modes: ${String((err as Error).message ?? err)}`, modes: [] };
  }
}

function registerModesIpc(): void {
  modeCtl = createModeController();
  const isModeSender = (e: IpcMainEvent | IpcMainInvokeEvent): boolean =>
    fromPanel(e) || fromTest(e) || [...modeWins.values()].some((w) => !w.isDestroyed() && w.webContents === e.sender);
  ipcMain.handle(CH.modesList, (e, id: unknown) => (fromPanel(e) && typeof id === 'number' ? listModesFor(id) : { supported: false, modes: [] }));
  ipcMain.handle(CH.modesApply, async (e, id: unknown, mode: unknown): Promise<ModeApplyResult> => {
    if (!fromPanel(e) || typeof id !== 'number') return { ok: false, error: 'not allowed' };
    if (!modeCtl) return { ok: false, error: 'Mode switching is available on Windows only.' };
    const list = await listModesFor(id);
    if (!list.supported || !list.device || !list.current) return { ok: false, error: list.error ?? 'Mode switching is not available for this display.' };
    const want = findListedMode(list.modes, mode);
    if (!want) return { ok: false, error: "That mode is not in the display's list." };
    if (sameMode(list.current, want)) return { ok: false, error: 'The display is already in this mode.' };
    const desc = describe(displayById(id) ?? screen.getPrimaryDisplay());
    return modeCtl.apply(id, list.device, friendlyName(desc.label, desc.identity), list.current, want);
  });
  ipcMain.on(CH.modesAnswer, (e, id: unknown, answer: unknown) => {
    if (!isModeSender(e) || typeof id !== 'number' || (answer !== 'keep' && answer !== 'revert')) return;
    void modeCtl?.answer(id, answer);
  });
  ipcMain.handle(CH.modesRevert, async (e, id: unknown): Promise<ModeApplyResult> => {
    if (!fromPanel(e) || typeof id !== 'number' || !modeCtl) return { ok: false, error: 'not allowed' };
    return modeCtl.revert(id);
  });
  ipcMain.handle(CH.linkGet, async (e, id: unknown): Promise<LinkResult> => {
    if (!fromPanel(e) || typeof id !== 'number') return { supported: false };
    if (process.platform !== 'win32') return { supported: false };
    const list = await listModesFor(id);
    if (!list.supported && !list.device) return { supported: false, error: list.error };
    try {
      const links = await readLinks();
      const link = list.device ? links.get(list.device.toUpperCase()) : undefined;
      return link ? { supported: true, link } : { supported: true, error: 'Windows did not report link details for this display.' };
    } catch (err) {
      return { supported: false, error: `Could not read the link info: ${String((err as Error).message ?? err)}` };
    }
  });
  ipcMain.handle(CH.saveImage, async (e, name: unknown, b64: unknown): Promise<string | null> => {
    if (!fromPanel(e) || !panelWin) return null;
    const png = decodePng(b64);
    if (!png) return null;
    const dir = path.join(app.getPath('pictures'), 'HPDL');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* the dialog still opens */ }
    const r = await dialog.showSaveDialog(panelWin, {
      title: 'Save image', defaultPath: path.join(dir, `${safeImageName(name)}.png`), filters: [{ name: 'PNG image', extensions: ['png'] }],
    });
    if (r.canceled || !r.filePath) return null;
    const file = /\.png$/i.test(r.filePath) ? r.filePath : `${r.filePath}.png`;
    try { fs.writeFileSync(file, png); return file; } catch (err) { console.warn('[saveImage] write failed:', String(err)); return null; }
  });
}

// --- estimated power (off by default; see app/power.ts) --------------------------------------------------------------------
const patternWins: BrowserWindow[] = [];
let sleepBlock: number | null = null;

function createPower(file: string): PowerMonitor {
  const m = new PowerMonitor({
    spawn: spawnLines,
    nvidiaSmi: () => nvidiaSmiPath(),
    otherGpus: async () => { try { return otherGpuNames(await app.getGPUInfo('basic')); } catch { return []; } },
    emit: (e) => panelWin?.webContents.send(CH.powerEvent, e),
    now: () => Date.now(),
    supported: process.platform === 'win32',
  });
  const s = readJsonFile(file);
  m.setEnabled(isRecord(s) && s.enabled === true);
  return m;
}

/** The same flat grey on every display. The panel keeps the keyboard and controller focus, so a hold of B still reaches it. */
function showPattern(): void {
  for (const d of screen.getAllDisplays()) {
    const win = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height, frame: false, show: false, focusable: false, skipTaskbar: true,
      backgroundColor: PATTERN_COLOUR, title: 'Measuring power', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
    });
    hardenWebContents(win.webContents, rendererDir);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.once('ready-to-show', () => { if (!win.isDestroyed()) { win.setBounds(d.bounds); win.showInactive(); } });
    patternWins.push(win);
    void win.loadURL(patternUrl());
  }
  // Covered by the pattern, the panel would count as hidden and stop reading the controller.
  panelWin?.webContents.setBackgroundThrottling(false);
  try { globalShortcut.register('Escape', () => panelWin?.webContents.send(CH.powerEvent, { type: 'cancel' })); } catch { /* the panel's own Esc still works */ }
}

function endPowerSession(): void {
  power?.stop();
  if (sleepBlock !== null) { powerSaveBlocker.stop(sleepBlock); sleepBlock = null; pushSwapStatus(); }
  if (patternWins.length === 0) return;
  for (const w of patternWins.splice(0)) if (!w.isDestroyed()) w.destroy();
  try { globalShortcut.unregister('Escape'); } catch { /* already gone */ }
  if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.setBackgroundThrottling(true);
}

function registerPowerIpc(file: string): void {
  ipcMain.handle(CH.powerEnabled, (e) => fromPanel(e) && !!power?.enabled);
  ipcMain.handle(CH.powerSetEnabled, (e, on: unknown) => {
    if (!fromPanel(e) || !power || typeof on !== 'boolean') return !!power?.enabled;
    if (!on) endPowerSession();
    power.setEnabled(on);
    try { writeJsonAtomic(file, { enabled: on }); } catch (err) { console.warn('[power] could not save the setting:', String(err)); }
    return power.enabled;
  });
  ipcMain.handle(CH.powerCheck, (e) => (fromPanel(e) && power ? power.check() : { ok: false }));
  ipcMain.handle(CH.powerStart, (e, pattern: unknown) => {
    if (!fromPanel(e) || !power) return 'not allowed';
    if (pattern === true && testWin && !testWin.isDestroyed()) return 'Close the test window first, so the screen shows only the measuring pattern.';
    endPowerSession();
    const err = power.start();
    if (err) return err;
    sleepBlock = powerSaveBlocker.start('prevent-display-sleep');
    if (pattern === true) showPattern();
    pushSwapStatus();
    return null;
  });
  ipcMain.handle(CH.powerStop, (e) => { if (fromPanel(e)) endPowerSession(); });
  ipcMain.handle(CH.powerGpu, (e) => (fromPanel(e) && power ? power.gpu() : { ok: false, gpus: [] }));
}

// --- swap displays (the button next to Target; decisions in swap-logic.ts, window moves in swap-exec.ts) -----------------
const swapper = new Swapper({
  displays: () => screen.getAllDisplays().map((d) => ({ id: d.id, bounds: { ...d.bounds }, workArea: { ...d.workArea } })),
  primaryId: () => screen.getPrimaryDisplay().id,
  panel: () => panelWin,
  test: () => testWin,
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  beforeMove: (plan) => {
    // A held-back reading (legacy SPL) was taken on the old display: file it before anything moves.
    ingestor?.flush();
    swappingFrom = plan.running ? plan.testFrom : null;
  },
  moved: (testTo, panelId) => {
    swappingFrom = null;
    panelSwap = { ...panelSwap, target: testTo };
    lan?.setDisplay(testTo);
    const desc = describe(findDisplay(testTo));
    if (testWin && !testWin.isDestroyed()) {
      testDisplayId = testTo;
      if (hostReady) testWin.webContents.send(CH.swapDisplayMoved, desc);
      if (pendingRun) pendingRun = { ...pendingRun, display: desc };
    }
    console.log(`[swap] test/target on display ${testTo}, panel on ${panelId}`);
    panelWin?.webContents.send(CH.swapMoved, { target: testTo });
  },
});

function swapInput(): SwapInput {
  const running = !!testWin && !testWin.isDestroyed();
  const under = (w: BrowserWindow): number => screen.getDisplayMatching(w.isMinimized() ? w.getNormalBounds() : w.getBounds()).id;
  const blocks: SwapBlock[] = [];
  if (modeCtl?.hasPending()) blocks.push(BLOCKS.mode);
  if (sleepBlock !== null) blocks.push(BLOCKS.power);
  blocks.push(...panelSwap.blocks);
  if (running && testSwapBlock) blocks.push(testSwapBlock);
  if (lanStarting > 0) blocks.push(BLOCKS.countdown);
  return {
    displays: screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea })),
    primaryId: screen.getPrimaryDisplay().id,
    panelId: panelWin && !panelWin.isDestroyed() ? under(panelWin) : null,
    testId: running ? testDisplayId ?? under(testWin!) : null,
    targetId: panelSwap.target ?? defaultDisplayId(),
    blocks,
  };
}

function swapStatus(): SwapStatus {
  const plan = swapper.plan(swapInput());
  return { block: plan.ok ? null : plan.block };
}

let swapPushTimer: NodeJS.Timeout | undefined;
function pushSwapStatus(): void {
  if (swapPushTimer) return;
  swapPushTimer = setTimeout(() => {
    swapPushTimer = undefined;
    if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send(CH.swapStatus, swapStatus());
  }, 60);
}

let lastSwapAt = 0;
/** From the panel button, the keyboard, a controller or the phone remote. */
async function requestSwap(from: 'panel' | 'test' | 'remote'): Promise<SwapStatus> {
  // A bouncing key or button must not swap there and straight back.
  if (Date.now() - lastSwapAt < 600) return swapStatus();
  const done = swapper.swap(swapInput());
  pushSwapStatus();
  const plan = await done;
  pushSwapStatus();
  if (plan.ok) { lastSwapAt = Date.now(); return swapStatus(); }
  const win = from === 'test' ? testWin : panelWin;
  if (win && !win.isDestroyed()) win.webContents.send(CH.swapNotice, `Cannot swap displays: ${plan.block.reason}.`);
  return { block: plan.block };
}

/** Ctrl+Shift+S in the panel or the test window. */
function swapShortcut(win: BrowserWindow, from: 'panel' | 'test'): void {
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || !input.control || !input.shift || input.alt || input.meta || input.code !== 'KeyS') return;
    e.preventDefault();
    if (!input.isAutoRepeat) void requestSwap(from);
  });
}

function registerSwapIpc(): void {
  ipcMain.handle(CH.swapRequest, (e) => (fromPanel(e) ? requestSwap('panel') : fromTest(e) ? requestSwap('test') : { block: null }));
  ipcMain.on(CH.swapReport, (e, s: unknown) => {
    if (!fromPanel(e) || !isRecord(s) || !Array.isArray(s.blocks)) return;
    panelSwap = {
      target: typeof s.target === 'number' ? s.target : null,
      blocks: s.blocks.slice(0, 8).map(parseBlock).filter((b): b is SwapBlock => !!b),
    };
    pushSwapStatus();
  });
  ipcMain.on(CH.swapReportTest, (e, b: unknown) => {
    if (!fromTest(e)) return;
    testSwapBlock = b === null ? null : parseBlock(b);
    pushSwapStatus();
  });
}

// --- LAN sync (P4) -----------------------------------------------------------------------------------------------------

function toTest(channel: string, data?: unknown): void {
  if (testWin && !testWin.isDestroyed() && hostReady) testWin.webContents.send(channel, data);
}

/** The host's / app-client's own test window as a synced-start participant. */
const localTest: LocalTest = {
  prepare(run: SyncRun, provisionalWallMs: number, displayId: number | null): boolean {
    const display = findDisplay(displayId);
    openTestWindow(display);
    sendRun({
      testId: run.testId, params: run.params, display: describe(display), ...(run.view ? { view: run.view } : {}),
      startAt: { runId: run.runId, atWallMs: provisionalWallMs, final: false, ...(run.slate ? { slate: run.slate } : {}), ...(run.overlay ? { overlay: run.overlay } : {}) },
    });
    return true;
  },
  start(runId, atWallMs) { toTest(CH.syncStart, { runId, atWallMs }); },
  stop() { if (testWin && !testWin.isDestroyed()) testWin.close(); },
  view(v) { toTest(CH.setViewIn, v); },
  params(p) { toTest(CH.params, p); },
  gesture(g) { toTest(CH.gestureIn, g); },
};

/** Remote commands handled here: gesture, closeTest, setView, padNav. Everything else goes to the panel. */
function handleRemote(cmd: string, args: Record<string, unknown>): boolean {
  switch (cmd) {
    case 'gesture':
      if (!isGesture(args.gesture)) return true;
      toTest(CH.gestureIn, args.gesture);
      lan?.relay({ t: 'gesture', gesture: args.gesture });
      return true;
    case 'closeTest':
      if (testWin && !testWin.isDestroyed()) testWin.close();
      return true;
    case 'swap-displays':
      void requestSwap('remote');
      return true;
    case 'setView':
      if (typeof args.view !== 'string') return true;
      toTest(CH.setViewIn, args.view);
      lan?.relay({ t: 'view', view: args.view });
      return true;
    case 'padNav':
      if (args.delta === 1 || args.delta === -1) panelWin?.webContents.send(CH.padNavToPanel, args.delta);
      return true;
    default:
      return false;
  }
}

function createLan(): LanController {
  return new LanController({
    flavor: FLAVOR,
    hostName: os.hostname(),
    webDir: path.join(app.getAppPath(), 'dist', 'web'),
    roots: () => media.roots(),
    mediaItems: () => media.rendererItems(),
    local: localTest,
    displayInfo: (id) => {
      const d = findDisplay(id);
      return { w: d.bounds.width, h: d.bounds.height, hz: d.displayFrequency || 0, dpr: d.scaleFactor };
    },
    forwardRemote: (cmd, args, from) => panelWin?.webContents.send(CH.remoteCommand, { cmd, args, from }),
    handleRemote,
    pushStatus: (st) => panelWin?.webContents.send(CH.lanStatusPush, st),
  });
}

function registerLanIpc(): void {
  const c = (): LanController => (lan ??= createLan());
  ipcMain.handle(CH.lanHostStart, async (e, opts: unknown) => {
    if (!fromPanel(e)) return c().status();
    const port = isRecord(opts) && typeof opts.port === 'number' && opts.port >= 1024 && opts.port <= 65535 ? Math.floor(opts.port) : undefined;
    return c().hostStart(port ? { port } : {});
  });
  ipcMain.handle(CH.lanHostStop, async (e) => (fromPanel(e) ? c().hostStop() : c().status()));
  ipcMain.handle(CH.lanStatus, (e) => (fromPanel(e) ? c().status() : null));
  ipcMain.handle(CH.lanJoin, async (e, addr: unknown, pin: unknown, name: unknown, opts: unknown) => {
    if (!fromPanel(e) || typeof addr !== 'string' || typeof pin !== 'string') return { ok: false, error: 'bad request', status: c().status() };
    const displayId = isRecord(opts) && typeof opts.displayId === 'number' ? opts.displayId : undefined;
    return c().join(addr, pin, typeof name === 'string' ? name.slice(0, 60) : '', displayId !== undefined ? { displayId } : {});
  });
  ipcMain.handle(CH.lanLeave, (e) => (fromPanel(e) ? c().leave() : c().status()));
  ipcMain.handle(CH.lanSyncRun, async (e, run: unknown, opts: unknown) => {
    if (!fromPanel(e) || !isRecord(run) || typeof run.testId !== 'string' || !isRecord(run.params)) throw new Error('bad sync run');
    const r: SyncRun = { ...(run as unknown as SyncRun), runId: typeof run.runId === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(run.runId) ? run.runId : c().newRunId() };
    const displayId = isRecord(opts) && typeof opts.displayId === 'number' ? opts.displayId : undefined;
    lanStarting++;
    pushSwapStatus();
    try { return await c().syncRun(r, displayId !== undefined ? { displayId } : {}); }
    finally { lanStarting--; pushSwapStatus(); }
  });
  ipcMain.on(CH.lanStopRun, (e) => { if (fromPanel(e)) lan?.stopRun(); });
  ipcMain.on(CH.lanPublishState, (e, state: unknown) => {
    if (!fromPanel(e)) return;
    const st = parseRemoteState(state);
    if (st) c().publishState(st);
  });
  ipcMain.on(CH.syncReady, (e, runId: unknown, rafWallMs: unknown, frameMs: unknown) => {
    const frame = typeof rafWallMs === 'number' && typeof frameMs === 'number' && Number.isFinite(rafWallMs) && Number.isFinite(frameMs) && frameMs > 0 ? { rafWallMs, frameMs } : undefined;
    if (fromTest(e) && typeof runId === 'string') lan?.localReady(runId, frame);
  });
  ipcMain.on(CH.syncRevealed, (e, runId: unknown, wall: unknown, frameMs: unknown) => {
    if (fromTest(e) && typeof runId === 'string' && typeof wall === 'number' && Number.isFinite(wall)) lan?.localRevealed(runId, wall, typeof frameMs === 'number' && Number.isFinite(frameMs) ? frameMs : 0);
  });
}

async function startLanAuto(): Promise<void> {
  if (!lanAuto) return;
  lan ??= createLan();
  await runLanAuto(lanAuto, {
    lan,
    resolveDisplay: (spec) => {
      const list = allDescriptors();
      const r = resolveDisplayArg(spec, list, defaultDisplayId());
      if (typeof r === 'string') return { id: list[0].id, descriptor: list[0], note: `${r}; using the first display` };
      return { id: r.id, descriptor: r };
    },
    quit: () => { void lan?.shutdown().finally(() => app.exit(0)); },
  });
}

function watchDisplays(): void {
  let timer: NodeJS.Timeout | undefined;
  let idTimer: NodeJS.Timeout | undefined;
  const push = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { panelWin?.webContents.send(CH.displaysChanged, allDescriptors()); pushSwapStatus(); }, 150);
  };
  // EDIDs only change when displays are added/removed; wait for Windows to settle before re-reading.
  const reread = () => {
    clearTimeout(idTimer);
    idTimer = setTimeout(() => { void refreshIdentities(); }, 1500);
  };
  screen.on('display-added', () => { push(); reread(); });
  screen.on('display-removed', (_e, d) => {
    modeCtl?.displayGone(d.id);
    // The panel must never stay off-screen (Windows usually moves it itself; make sure).
    setTimeout(() => { if (!swapper.busy) swapper.rescuePanel(); }, 500);
    push();
    reread();
  });
  screen.on('display-metrics-changed', push);
}

if (!shotOpts && !timingOpts && !qaOpts && !instanceName && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    hardenSession();
    media = new MediaState({
      flavor: FLAVOR,
      settingsFile: path.join(app.getPath('userData'), 'media-settings.json'),
      // "My media": data\my-media for the zip and Lite builds (userData is data\ there), else in the usual app data folder.
      ...(shotOpts ? {} : { myMediaDir: path.join(app.getPath('userData'), MY_MEDIA_DIR) }),
      // QA packs mode sees only where an install lands (userData, or the exe folder in a packaged build): no dev repo, no resources.
      env: qaOpts?.mode === 'packs'
        ? { userDataDir: app.getPath('userData'), ...(installRoot().kind === 'exe' ? { installDir: path.resolve(installRoot().root, '..', '..') } : {}) }
        : {
          ...(process.env.PORTABLE_EXECUTABLE_DIR ? { portableDir: process.env.PORTABLE_EXECUTABLE_DIR } : {}),
          installDir: path.dirname(process.execPath),
          userDataDir: app.getPath('userData'),
          resourcesPath: process.resourcesPath,
          repoRoot: app.getAppPath(),
        },
    });
    media.reload();
    packs = new PackManager({
      flavor: FLAVOR,
      cfg: distCfg,
      http: createHttp({ allow: (u) => isAllowedUrl(u, distCfg.base), userAgent: `HPDL/${app.getVersion()}` }),
      enabled: () => media.downloads().enabled,
      installRoot: () => installRoot().root,
      active: (pack) => { const p = media.info().packs.find((x) => x.name === pack); return p ? { dir: p.dir, source: p.source, bytes: p.bytes } : null; },
      reload: () => media.reload(),
      emit: (s) => panelWin?.webContents.send(CH.packProgress, s),
    });
    const updateMode = pickUpdateMode({ flavor: FLAVOR, platform: process.platform, packaged: app.isPackaged, portableFlag: dataPlan.mode !== 'installed', portableExe: !!process.env.PORTABLE_EXECUTABLE_DIR });
    updates = new UpdateController({
      flavor: FLAVOR, mode: updateMode, version: app.getVersion(), cfg: distCfg,
      http: createHttp({ allow: (u) => isAllowedUrl(u, distCfg.base), userAgent: `HPDL/${app.getVersion()}` }),
      settings: {
        enabled: () => media.updates().enabled,
        noticeSeen: () => media.downloads().noticeSeen,
        setEnabled: (on) => media.setUpdates(on),
        last: () => media.updates().last,
        markChecked: (ts) => media.markUpdateCheck(ts),
      },
      openExternal: (u) => { void shell.openExternal(u); },
      ...(updateMode === 'nsis' ? { nsis: createNsisDriver } : {}),
      emit: (st) => panelWin?.webContents.send(CH.updatesPush, st),
    });
    const ud = app.getPath('userData');
    playlistStore = new ListStore(path.join(ud, 'playlists.json'), parsePlaylists, (l) => ({ version: 1, playlists: l }));
    const cardFile = (name: string): ListStore<DeviceScorecard> => new ListStore(path.join(ud, name), parseCards, (l) => ({ version: 1, devices: l }));
    power = createPower(path.join(ud, 'power-settings.json'));
    scorecardStore = new PowerCardStore(cardFile('scorecard.json'), cardFile('scorecard-power.json'), () => !!power?.enabled);
    profileStore = new ListStore(path.join(ud, 'camera-profiles.json'), parseProfiles, (l) => ({ version: 1, profiles: l }));
    protocol.handle(MEDIA_SCHEME, (req) => handleMediaRequest(req, media.roots()));
    registerMediaItemsIpc();
    if (shotOpts) {
      void runShot(shotOpts, { rendererDir, preloadPath, secureWebPrefs, describe, hardenWebContents, descriptors: allDescriptors, defaultDisplayId, mediaInfo: () => media.info(), credits: () => media.credits() });
      return;
    }
    if (timingOpts) {
      void runTiming(timingOpts, {
        rendererDir,
        secureWebPrefs,
        prepare: async () => { try { edidCandidates = await readEdids(); } catch { /* identity is optional */ } },
        descriptors: allDescriptors,
        autoDisplayId: defaultDisplayId,
        hardenWebContents,
      });
      return;
    }
    registerIpc();
    registerMyMediaIpc({ media, panel: () => panelWin, fromPanel });
    registerModesIpc();
    registerSwapIpc();
    registerPowerIpc(path.join(ud, 'power-settings.json'));
    registerPacksIpc();
    registerUpdatesIpc();
    registerLanIpc();
    watchDisplays();
    if (lanAuto) {
      // Headless LAN QA: no control panel; the test window is opened by the synced run.
      void refreshIdentities().then(() => startLanAuto());
      return;
    }
    if (qaOpts) {
      // Headless playlist run: the panel autostarts the preset (see core/ui/shootout.ts) and reports back through log events.
      const rec = new QaRecorder(qaOpts);
      const failTimer = setTimeout(() => { console.error('[qa] timeout'); rec.add('panel', 'qa-timeout', null); rec.write(); app.exit(2); }, qaOpts.timeoutMs);
      qaHook = (from, event, data) => {
        rec.add(from, event, data);
        if (from === 'panel' && (event === 'qa-done' || event === 'quick-done' || event === 'qa-packs-done')) {
          clearTimeout(failTimer);
          if (event === 'qa-packs-done') {
            // What the app would play after the run: the real discovery result, plus where the install went.
            const info = media.info();
            rec.extra = {
              installDir: packTargetDir(installRoot().root, qaOpts.pack),
              installRootKind: installRoot().kind,
              discovery: { packFound: info.packs.some((p) => p.name === qaOpts.pack), packs: info.packs, packItems: info.packItems, warnings: info.warnings },
            };
          }
          const file = rec.write();
          console.log(`[qa] wrote ${file}`);
          app.exit(event === 'qa-packs-done' && isRecord(data) && data.ok === false ? 1 : 0);
        }
      };
      ipcMain.on(CH.syncRevealed, (e, runId: unknown, wall: unknown) => { if (fromTest(e)) rec.add('test', 'revealed', { runId, wall }); });
      if (qaOpts.mode === 'packs') {
        // QA only: the tamper step. Registered only in this mode, and it only ever touches the pack install folder.
        ipcMain.handle(CH.qaTamper, (e, p: unknown) => {
          const pack = asPack(p);
          if (!fromPanel(e) || !pack) return { ok: false, error: 'bad request' };
          const dir = packTargetDir(installRoot().root, pack);
          const list = readPackList(dir);
          return tamperPack({ qa: true, installDir: dir, files: list ? list.files.map((f) => f.path) : [] });
        });
      }
      createPanel({ qa: qaOpts.mode, stepSec: String(qaOpts.stepSec), countdown: String(qaOpts.countdownSec), ...(qaOpts.mode === 'packs' ? { steps: qaOpts.steps.join(','), pack: qaOpts.pack } : {}) });
      void refreshIdentities();
      return;
    }
    createPanel();
    void refreshIdentities();
    // Update check: only when the setting is on and at most once per 24 h while up to date (UpdateController.autoCheck).
    setTimeout(() => { void updates.autoCheck(); }, 4000);
    // Dev/QA convenience: --open=<testId> opens that test on the default display at startup.
    const openArg = process.argv.find((a) => a.startsWith('--open='));
    if (openArg) {
      const display = findDisplay(null);
      openTestWindow(display);
      sendRun({ testId: openArg.slice(7), params: {}, display: describe(display) });
    }
  });
  // A second launch of the exe must never look like "nothing happened": show the running panel.
  app.on('second-instance', () => bringPanelForward());
  app.on('window-all-closed', () => { if (!lanAuto) app.quit(); });
  let modesQuitting = false;
  app.on('before-quit', (e) => {
    // A mode the user never kept goes back before the app exits (bounded wait; kept modes stay until Revert or a restart).
    if (modeCtl && !modesQuitting && modeCtl.hasPending()) {
      e.preventDefault();
      modesQuitting = true;
      void Promise.race([modeCtl.revertPending('quit'), new Promise<void>((r) => setTimeout(r, 12_000))]).finally(() => app.quit());
      return;
    }
    endPowerSession();
    power?.stopAll();
    void lan?.shutdown();
    if (packs) for (const p of packs.packs()) packs.cancel(p);
  });
  app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch { /* ignore */ } });
}
