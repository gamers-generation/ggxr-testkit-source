// SPDX-License-Identifier: GPL-3.0-only
// Types and IPC channel names shared by main, preload and renderers.
import type { DeviceScorecard, DisplayIdentity, Flavor, Gesture, MediaItem, PackStatus, Playlist, ScoreEntry, SyncRun, ClockEstimate } from '../core/types';
import type { CameraProfile } from '../core/fov/types';
import type { MyMediaApi } from '../core/media/mymedia';
import type { WindowsBattery } from '../core/power/readings';
import type { SyncResult, PeerRunState } from './lan/coordinator';
import type { RemoteState, PeerRole } from './lan/protocol';
import type { SwapBlock } from './swap-logic';

export type { SyncResult, PeerRunResult, PeerRunState } from './lan/coordinator';
export type { RemoteState, PeerRole } from './lan/protocol';
export type { SwapBlock } from './swap-logic';

export interface DisplayDescriptor {
  id: number;
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
  /** Native pixels (bounds * scaleFactor, rounded). */
  pixels: { width: number; height: number };
  scaleFactor: number;
  /** display.displayFrequency, 0 if unknown. */
  refreshRate: number;
  colorDepth: number;
  internal: boolean;
  primary: boolean;
  rotation: number;
  /** Whether this display has a touchscreen, when the OS says (or rules it out); undefined = unknown. */
  touch?: boolean;
  /** Parsed from the EDID when it could be read and matched to this display. */
  identity?: DisplayIdentity;
}

export interface RunTestPayload {
  testId: string;
  params: Record<string, unknown>;
  display: DisplayDescriptor;
  /** Android swap: the snapshot() of the same test on the other screen. Never carries a warning acceptance. */
  resume?: Record<string, unknown>;
  /** Set only by the headless shot mode. */
  shot?: { acceptFlash: boolean };
  /** Suite: the view to start on (default: the first). */
  view?: string;
  /** Suite: current parameter values of every view, by view id (the panel keeps them across switches). */
  viewParams?: Record<string, Record<string, unknown>>;
  /** Set only by the `npm run timing` harness (acceptFlash pre-accepts the gate; seconds = measurement length). */
  timing?: { acceptFlash: boolean; seconds: number };
  /**
   * Start-at capability (LAN sync, playlists). The test mounts behind a full-screen black cover and ctx.startAtMs is set to
   * `atWallMs` converted to the window's performance.now(). The cover is removed in the first frame whose expected present
   * time reaches the target. `atWallMs` is in the receiving window's machine wall clock (performance.timeOrigin +
   * performance.now()). final=false means a provisional value: a `start` message (CH.syncStart) with the real time follows.
   */
  startAt?: StartAt;
  /** Set only by the QA modes: the test window logs what the slate layer painted (slate-trace). */
  trace?: boolean;
}

export interface StartAt {
  runId: string;
  atWallMs: number;
  final: boolean;
  /** From SyncRun: the playlist runner (not the sync layer) renders the slate and the burned-in overlay. */
  slate?: SyncRun['slate'];
  overlay?: SyncRun['overlay'];
}

/** Live frame-rate measurement sent by the test window about once a second. */
export interface HzReport { hz: number; periodMs: number; jitterMs: number; missed: number; samples: number; pacingMismatch?: { measuredHz: number; displayHz: number } }
/** Same, tagged with the display the test window is on (main -> panel). */
export interface MeasuredHz extends HzReport { displayId: number | null }

/** Harness summary from the test window's own frame clock (first 30 frames discarded). */
export interface TimingSummary extends HzReport {
  meanMs: number;
  frames: number;
  warmupMs: number;
  discardedIntervals: number;
  missedEvents: { frame: number; dt: number; skipped: number }[];
}

/** Media pack state shown in the panel. */
export interface MediaInfo {
  flavor: Flavor;
  /** Active pack folder, or null when no pack was found. */
  packDir: string | null;
  source: 'user' | 'portable' | 'downloaded' | 'resources' | 'dev' | null;
  packItems: number;
  /** Total size of the pack's usable files on disk. */
  packBytes: number;
  /** Per-pack summary (local-media build: local then public; public build: public only). */
  packs: { name: 'local' | 'public'; dir: string; items: number; bytes: number; source: 'user' | 'portable' | 'downloaded' | 'resources' | 'dev' }[];
  /** Items present in both packs (generated / owned by Kenzo); the local copy is used, no warning. */
  shared: number;
  warnings: string[];
  /** Folders that were searched, in order. */
  searched: string[];
  /** The folder the user picked with "Media pack folder...", if any. */
  userPackDir: string | null;
  ownFolders: { path: string; items: number; truncated: boolean }[];
  ownItems: number;
}

// ---- Pack manager (P4.5) ----
export interface PackSettings {
  downloadsEnabled: boolean;
  /** The "the app will contact GitHub" notice was already shown and accepted. */
  noticeSeen: boolean;
  /** False until the GitHub owner is set (the panel then says the build has no download source set). */
  configured: boolean;
  flavor: Flavor;
  /** Folder new packs are installed into. */
  installDir: string;
  /** Copy a pack from a local or network folder (both builds; a public build accepts only a public pack). */
  canCopyFromFolder: boolean;
  /** First-run prompt: public build, no pack found and the prompt not answered yet. Null when it should not show. */
  firstRun: FirstRunPrompt | null;
}
export interface FirstRunPrompt {
  /** Pack version and size from the build's release hint (the real size is read from the release once the download starts). */
  version: string;
  bytes: number;
  /** Where the pack goes (data\media next to the exe for the zip and Lite builds). */
  installDir: string;
  /** Where it comes from, for the prompt text. */
  source: string;
}
export interface PackActionResult { ok: boolean; cancelled?: boolean; error?: string; pack?: Flavor; statuses: PackStatus[] }
export interface PackVerifyResult extends PackActionResult { checked: number; bad: { path: string; reason: 'missing' | 'size' | 'hash' }[] }

// ---- App updates (P4.5 T3) ----
export interface UpdateState {
  /** disabled: the local-media build never checks. nsis: installed Windows build (download and install). zip: notify only. */
  mode: 'disabled' | 'zip' | 'nsis';
  flavor: Flavor;
  version: string;
  enabled: boolean;
  /** The one-time GitHub notice was already shown (shared with pack downloads). */
  noticeSeen: boolean;
  configured: boolean;
  status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'error';
  info?: { version: string; name: string; /** Plain text lines, never HTML. */ notes: string[]; canOpenPage: boolean };
  progress?: { percent: number; bytesPerSec: number };
  error?: string;
  lastChecked?: number;
}

export interface CreditRow {
  id: string;
  title: string;
  scope: 'public' | 'local';
  license: string;
  attribution: string;
  source?: string;
  shipUnmodifiedOnly?: boolean;
}

export const GESTURES: readonly Gesture[] = ['swipe-left', 'swipe-right', 'swipe-up', 'swipe-down', 'tap', 'long-press'];

/** Optional extras of openTest. `startAtWallMs` / `startInMs` use the start-at capability (cover until that moment; the same
 *  t=0 for ctx.startAtMs). startAtWallMs is a machine wall time (performance.timeOrigin + performance.now()); startInMs is
 *  relative to now. */
export interface OpenTestExtra {
  view?: string;
  viewParams?: Record<string, Record<string, unknown>>;
  startAtWallMs?: number;
  startInMs?: number;
}

// ---- LAN sync (P4) ----
export interface LanHostOptions { port?: number; name?: string }

export interface LanPeerInfo {
  id: string;
  name: string;
  role: PeerRole;
  addr: string;
  /** Host clock minus the peer's clock, as measured by the peer (null until the first burst completes). */
  offsetMs: number | null;
  rttMs: number | null;
  /** Spread of the kept clock samples. */
  spreadMs: number | null;
  /** Reveal time minus scheduled start of the last synced run (positive = late). */
  lastErrorMs: number | null;
  state: PeerRunState;
  display?: { w: number; h: number; hz: number; dpr: number };
}

export interface LanJoinStatus {
  connected: boolean;
  addr: string | null;
  hostName: string | null;
  clock: ClockEstimate | null;
  error: string | null;
}

export interface LanStatus {
  enabled: boolean;
  port: number | null;
  /** LAN addresses of this PC (virtual adapters skipped where recognisable). */
  ips: string[];
  pin: string | null;
  /** First pairing URL, e.g. http://192.168.1.20:47820/?pin=123456 (null when off). */
  url: string | null;
  urls: string[];
  /** QR code (SVG markup) of `url`. */
  qrSvg: string | null;
  peers: LanPeerInfo[];
  /** Set while this app is joined to another host. */
  joined: LanJoinStatus | null;
  /** Result of the last synced run started from this host. */
  lastRun: SyncResult | null;
  error: string | null;
}

export interface LanJoinResult { ok: boolean; error?: string; status: LanStatus }

export interface RemoteCommand { cmd: string; args: Record<string, unknown>; from: string }

// ---- P4 shootout: playlists, quick check, scorecard, reports ----
/** The question shown big at the bottom of the test window during the guided Quick check (null clears it). */
export interface QuickPrompt {
  id: string;
  /** "3 of 8" */
  step: string;
  question: string;
  hint?: string;
  kind: 'yn' | 'rating' | 'info';
  options: { key: string; label: string }[];
  canBack: boolean;
}

/** A log event of the test window, forwarded to the panel. */
export interface TestLogEvent { event: string; data: unknown }

export interface ReportSaveRequest { deviceName: string; stem: string; html: string; json: string }
export interface ReportSaveResult { ok: boolean; dir?: string; htmlPath?: string; jsonPath?: string; error?: string }
export interface ExportResult { ok: boolean; path?: string; cancelled?: boolean; error?: string }
export type ScorecardExportKind = 'devices-csv' | 'entries-csv' | 'json';
export interface ScorecardImportResult { ok: boolean; cancelled?: boolean; added?: number; error?: string; cards: DeviceScorecard[] }

// ---- Display mode switch (P4.8 A1) and link info ----
export interface DisplayMode { w: number; h: number; hz: number; bpp: number }

export interface ModeListResult {
  /** False on Linux / macOS, or when the display cannot be matched to a Windows device (then `error` says why). */
  supported: boolean;
  error?: string;
  /** Windows device name, e.g. \\.\DISPLAY2. */
  device?: string;
  current?: DisplayMode;
  /** Modes the display lists (32 bpp, deduplicated, largest first). */
  modes: DisplayMode[];
  /** Set while this app has changed the display: the mode it had before the first change. */
  original?: DisplayMode;
  /** A "Keep this mode?" countdown is running for this display. */
  pending?: boolean;
}
export interface ModeApplyResult { ok: boolean; error?: string }

/** The "Keep this mode?" countdown, pushed to the panel and to the test window on the changed display. */
export interface ModePrompt {
  displayId: number;
  from: DisplayMode;
  to: DisplayMode;
  /** Wall clock (Date.now()) when the app reverts on its own. */
  deadlineWallMs: number;
  totalSec: number;
  /** Shown as the display name in the overlay. */
  label: string;
  /** The Ctrl+Shift+F12 revert hotkey is registered (the overlay only mentions it when it is). */
  hotkey?: boolean;
}
export type ModeAnswer = 'keep' | 'revert';
/** A finished keep-or-revert decision (panel files it in the scorecard). */
export interface ModeOutcome {
  displayId: number;
  from: DisplayMode;
  to: DisplayMode;
  kept: boolean;
  reason: 'keep' | 'revert' | 'timeout' | 'hotkey' | 'quit' | 'window-closed' | 'display-lost';
}

/** What the display actually receives (Windows QueryDisplayConfig). */
export interface LinkReading {
  /** HDMI, DisplayPort, DisplayPort (embedded), Internal, USB or other, ... */
  output: string;
  targetName: string;
  width: number; height: number;
  /** Exact refresh from the signal's rational vSync, 3 decimals. */
  hz: number;
  scanLine: 'progressive' | 'interlaced' | 'unspecified';
  bitsPerColor: number;
  hdr: boolean;
  hdrSupported: boolean;
  colorEncoding?: string;
  sdrWhiteNits?: number;
  /** Total timing size including blanking and the pixel clock, when Windows reports them. */
  totalWidth?: number; totalHeight?: number; pixelClockMHz?: number;
}
export interface LinkResult { supported: boolean; error?: string; link?: LinkReading }

// ---- Estimated power (Windows; off by default) ----
export interface PowerRaw { /** ms */ t: number; battery: WindowsBattery; /** Built-in screen, percent; null when Windows does not say. */ brightness: number | null }
export interface PowerCheck { ok: boolean; error?: string; raw?: PowerRaw }
/** One row per GPU; without watts the GPU's power is not available. */
export interface GpuResult { ok: boolean; error?: string; gpus: { name: string; watts?: number; plusMinus?: number; updates?: number; seconds?: number }[] }
/** sample: a battery reading of the running step. ended: the helper stopped by itself. cancel: Esc was pressed. */
export type PowerEvent = { type: 'sample'; raw: PowerRaw } | { type: 'ended' } | { type: 'cancel' };
export interface PowerApi {
  enabled(): Promise<boolean>;
  /** Off stops every sensor process. Resolves to the stored value. */
  setEnabled(on: boolean): Promise<boolean>;
  check(): Promise<PowerCheck>;
  /** Starts the readings of one step; with `pattern` the same flat grey covers every display until stop(). Null = started. */
  start(pattern: boolean): Promise<string | null>;
  stop(): Promise<void>;
  gpu(): Promise<GpuResult>;
  onEvent(cb: (e: PowerEvent) => void): () => void;
}

/** Keyboard shortcut of Swap displays (handled in main, in the panel and the test window; not a global hotkey). */
export const SWAP_SHORTCUT = 'Ctrl+Shift+S';
/** null block = a swap is possible now. */
export interface SwapStatus { block: SwapBlock | null }
/** Swap displays (desktop app and, in its own way, Android). */
export interface SwapApi {
  /** Panel, test window: swap now. A refused swap comes back with its reason. */
  request(): Promise<SwapStatus>;
  /** Panel: the selected target display and what the panel itself is busy with. */
  report(s: { target: number | null; blocks: SwapBlock[] }): void;
  /** Test window: what the running test is busy with (null = nothing). */
  reportTest(block: SwapBlock | null): void;
  /** Panel: the button's state. */
  onStatus(cb: (s: SwapStatus) => void): () => void;
  /** Panel: a swap happened; `target` is the new target display. */
  onMoved(cb: (m: { target: number }) => void): () => void;
  /** Test window: it now shows on this display (the test keeps running). */
  onDisplayMoved(cb: (d: DisplayDescriptor) => void): () => void;
  /** Panel, test window: why a swap asked for by key, controller or remote did not happen. */
  onNotice(cb: (text: string) => void): () => void;
}

export interface GgxrApi {
  /** Set by the Android shim only. */
  readonly platform?: 'android';
  flavor: Flavor;
  /** Absent in the browser client. */
  swap?: SwapApi;
  /** Estimated power; only the desktop app has it. */
  power?: PowerApi;
  listDisplays(): Promise<DisplayDescriptor[]>;
  /** Like listDisplays, but first waits (up to ~3 s) until the EDID identities have been resolved in main. Optional: browsers have no EDID. */
  displaysReady?(): Promise<DisplayDescriptor[]>;
  /** Returns the default display id (known XR glasses, else first non-primary, else primary). */
  defaultDisplayId(): Promise<number | null>;
  onDisplaysChanged(cb: (displays: DisplayDescriptor[]) => void): () => void;
  openTest(displayId: number, testId: string, params: Record<string, unknown>, extra?: OpenTestExtra): Promise<boolean>;
  /** Panel: switch the open suite to a view (the test window keeps each view's parameters). */
  setView(view: string): void;
  /** Test window: receive a view switch requested by the panel. */
  onSetView(cb: (view: string) => void): () => void;
  /** Test window -> main -> panel: the active view changed (Tab / controller / panel). */
  viewChanged(suite: string, view: string): void;
  /** Panel: the open suite's active view changed in the test window. */
  onViewChanged(cb: (v: { suite: string; view: string }) => void): () => void;
  updateParams(params: Record<string, unknown>): void;
  closeTest(): void;
  onTestClosed(cb: () => void): () => void;
  onRunTest(cb: (p: RunTestPayload) => void): () => void;
  onParams(cb: (params: Record<string, unknown>) => void): () => void;
  /** Panel -> test window: relay a gesture (touch pad / buttons). */
  sendGesture(g: Gesture): void;
  /** Test window: receive a gesture relayed from the panel. */
  onGesture(cb: (g: Gesture) => void): () => void;
  /** Display the calling window is currently on. */
  getDisplayInfo(): Promise<DisplayDescriptor | null>;
  /** Test window host tells main it can receive run-test. */
  hostReady(): void;
  /** Test window host tells main the test has mounted and painted 2 frames. */
  testRendered(): void;
  log(event: string, data?: unknown): void;
  /** Test window -> main: live measured refresh rate. */
  reportHz(r: HzReport): void;
  /** Panel: measured refresh rate of the active test window (null when the test closes). */
  onMeasuredHz(cb: (m: MeasuredHz | null) => void): () => void;
  /** Test window -> main (timing harness only). */
  timingDone(s: TimingSummary): void;
  /** Test window -> main -> panel: controller LB/RB asked for the previous/next test. */
  /** Controller in the test window: -1 / +1 = previous / next test in the panel, 0 = bring the panel's test list forward. */
  padNav(delta: -1 | 0 | 1): void;
  /** Test window: the active pack + own-media items, with variant files rewritten to ggxr-media:// URLs. */
  mediaItems(): Promise<MediaItem[]>;
  /** Panel: media pack state. */
  mediaInfo(): Promise<MediaInfo>;
  /** Panel: open a folder picker for the pack folder (null result = cancelled; the current info is returned). */
  pickPackFolder(): Promise<MediaInfo>;
  /** Panel: forget the user-chosen pack folder. */
  clearPackFolder(): Promise<MediaInfo>;
  addOwnFolder(): Promise<MediaInfo>;
  removeOwnFolder(path: string): Promise<MediaInfo>;
  credits(): Promise<CreditRow[]>;
  /** Panel: the "My media" section. */
  myMediaState: MyMediaApi['myMediaState'];
  myMediaRescan: MyMediaApi['myMediaRescan'];
  myMediaAdd: MyMediaApi['myMediaAdd'];
  myMediaCancel: MyMediaApi['myMediaCancel'];
  myMediaOpenFolder(): void;
  myMediaRemove: MyMediaApi['myMediaRemove'];
  onMyMediaProgress: MyMediaApi['onMyMediaProgress'];

  // ---- pack manager (panel). Nothing here contacts the network unless downloads were turned on. ----
  packsSettings(): Promise<PackSettings>;
  /** Turn downloads on or off. The first time on, the panel shows the notice first. */
  packsSetDownloads(enabled: boolean): Promise<PackSettings>;
  /** Records that the first-run media prompt was answered, so it does not show again. */
  packsFirstRunDone(): Promise<PackSettings>;
  /** Installed state of every pack this build can use. Never touches the network. */
  packsStatus(): Promise<PackStatus[]>;
  /** List the newest releases (network; does nothing while downloads are off). */
  packsCheck(): Promise<PackStatus[]>;
  packInstall(pack: Flavor): Promise<PackActionResult>;
  packCancel(pack: Flavor): void;
  /** Removes a pack this app downloaded or copied. Never a bundled pack or your own pack folder. */
  packRemove(pack: Flavor): Promise<PackActionResult>;
  packVerify(pack: Flavor): Promise<PackVerifyResult>;
  /** Local-media build: pick a folder and copy the pack in, checking every file. */
  packCopyFromFolder(): Promise<PackActionResult>;
  /** QA packs mode only (main registers the handler only then): append a byte to the first non-manifest file of the installed pack. */
  qaTamper(pack: Flavor): Promise<{ ok: boolean; file?: string; error?: string }>;
  // ---- app updates (panel). Nothing here contacts the network unless update checks were turned on. ----
  updatesState(): Promise<UpdateState>;
  updatesSetEnabled(enabled: boolean): Promise<UpdateState>;
  updatesCheck(): Promise<UpdateState>;
  updatesDownload(): Promise<UpdateState>;
  updatesInstall(): void;
  /** Opens the release page found by the last check (the address is validated in main). */
  updatesOpenPage(): Promise<boolean>;
  onUpdatesState(cb: (s: UpdateState) => void): () => void;
  /** Progress and state changes of any pack job. */
  onPackProgress(cb: (s: PackStatus) => void): () => void;
  /** Panel: previous/next test requested from the test window's controller. */
  onPadNav(cb: (delta: -1 | 0 | 1) => void): () => void;

  // ---- start-at / synced start (test window side) ----
  /** Test window: the test is mounted behind the cover and waiting for `start` (or for its final startAt). */
  /** The host window also reports its last rAF time (wall ms) and frame period so the start can be phase-aligned. */
  syncReady(runId: string, rafWallMs?: number, frameMs?: number): void;
  /** Test window: the cover came off. `revealWallMs` = the frame time in this window's machine wall clock. */
  syncRevealed(runId: string, revealWallMs: number, frameMs: number): void;
  /** Test window: the final start time of a prepared run (same wall clock as RunTestPayload.startAt). */
  onSyncStart(cb: (s: { runId: string; atWallMs: number }) => void): () => void;
  /** Test window (browser client only): the host asked to stop the running test. */
  onSyncStop(cb: () => void): () => void;

  // ---- LAN sync (panel) ----
  lanHostStart(opts?: LanHostOptions): Promise<LanStatus>;
  lanHostStop(): Promise<LanStatus>;
  lanStatus(): Promise<LanStatus>;
  onLanStatus(cb: (s: LanStatus) => void): () => void;
  /** Join another GGXR app as a client: "ip", "ip:port" or a URL, the host's PIN and this device's name. `displayId` = the display for the test window. */
  lanJoin(addr: string, pin: string, name: string, opts?: { displayId?: number }): Promise<LanJoinResult>;
  lanLeave(): Promise<LanStatus>;
  /**
   * Synced start for the host's own test window plus every connected peer (works with no peers: a local start).
   * Resolves after every window revealed (or ~3 s after the scheduled start). Per-peer errors are in `peers[].errorMs`.
   */
  lanSyncRun(run: SyncRun, opts?: { displayId?: number }): Promise<SyncResult>;
  /** Stop the synced run on every peer (does not close the host's own window). */
  lanStopRun(): void;
  /** Panel: publish the state the phone remote shows. */
  lanPublishState(state: RemoteState): void;
  /** Panel: remote commands the main process does not handle itself ('open', 'playlist-*', 'quick-answer'). */
  onRemoteCommand(cb: (c: RemoteCommand) => void): () => void;

  // ---- playlists (userData/playlists.json; the built-in preset is not stored) ----
  playlistsLoad(): Promise<Playlist[]>;
  /** Replaces the stored list (validated); returns what was stored. */
  playlistsSave(list: Playlist[]): Promise<Playlist[]>;

  // ---- scorecard (userData/scorecard.json) ----
  scorecardLoad(): Promise<DeviceScorecard[]>;
  /** Replace the stored cards (edits of names, claimed values, deleted entries, manual entries). */
  scorecardSave(cards: DeviceScorecard[]): Promise<DeviceScorecard[]>;
  /** File one entry under the device of display `displayId` (null = the default display). */
  scorecardAddEntry(displayId: number | null, entry: ScoreEntry): Promise<DeviceScorecard[]>;
  /** Pushed when test windows add entries. */
  onScorecardChanged(cb: (cards: DeviceScorecard[]) => void): () => void;
  scorecardExport(kind: ScorecardExportKind): Promise<ExportResult>;
  scorecardImport(): Promise<ScorecardImportResult>;

  // ---- FOV method B camera profiles (userData/camera-profiles.json) ----
  cameraProfilesLoad(): Promise<CameraProfile[]>;
  cameraProfilesSave(list: CameraProfile[]): Promise<CameraProfile[]>;

  // ---- quick check ----
  /** Panel: show (or clear with null) the question in the test window. */
  testPrompt(p: QuickPrompt | null): void;
  /** Test window: the prompt to show. */
  onTestPrompt(cb: (p: QuickPrompt | null) => void): () => void;
  /** Test window: the viewer answered with a key ('y', 'n', '1'..'5', 'skip', 'back'). */
  promptAnswer(key: string): void;
  /** Panel: an answer given in the test window. */
  onPromptAnswer(cb: (key: string) => void): () => void;
  /** Panel: every log event of the test window (e.g. 'mounted' with the display's HDR state). */
  onTestLog(cb: (e: TestLogEvent) => void): () => void;
  /** Save the report as HTML + JSON in Documents\GGXR Reports (zip build: <exe dir>\data\reports). */
  reportSave(r: ReportSaveRequest): Promise<ReportSaveResult>;
  /** Show a file or folder in Explorer (only inside the reports folder or the app's data folder). */
  showInFolder(path: string): Promise<boolean>;

  // ---- display mode switch (panel + test window; Windows only, others report supported: false) ----
  modesList(displayId: number): Promise<ModeListResult>;
  /** Panel: switch to a mode the display lists. Starts the 15 s "Keep this mode?" countdown on success. */
  modesApply(displayId: number, mode: { w: number; h: number; hz: number }): Promise<ModeApplyResult>;
  /** Panel or test window: answer the countdown. */
  modesAnswer(displayId: number, answer: ModeAnswer): void;
  /** Panel: put the display back to the mode it had before this app changed it. */
  modesRevert(displayId: number): Promise<ModeApplyResult>;
  /** Panel and test window: the countdown (null = none running). */
  onModePrompt(cb: (p: ModePrompt | null) => void): () => void;
  /** Panel: a decision was made (kept, reverted, timed out, hotkey, quit). */
  onModeOutcome(cb: (o: ModeOutcome) => void): () => void;
  /** Panel: what the display's video link negotiated. */
  linkGet(displayId: number): Promise<LinkResult>;
  /** Panel: Save dialog (default Pictures\GGXR Test Kit\<defaultName>.png). Returns the path, or null on cancel or invalid PNG. */
  saveImage(defaultName: string, pngBase64: string): Promise<string | null>;
}

export const CH = {
  listDisplays: 'displays:list',
  displaysReady: 'displays:ready',
  defaultDisplay: 'displays:default',
  displaysChanged: 'displays:changed',
  openTest: 'test:open',
  updateParams: 'test:update-params',
  closeTest: 'test:close',
  testClosed: 'test:closed',
  runTest: 'run-test',
  params: 'update-params',
  gestureOut: 'test:gesture',   // panel -> main
  gestureIn: 'gesture',         // main -> test window
  displayInfo: 'display:self',
  hostReady: 'host:ready',
  rendered: 'host:rendered',
  log: 'host:log',
  hz: 'host:hz',
  measuredHz: 'host:measured-hz',
  timingDone: 'host:timing-done',
  setView: 'test:set-view',
  setViewIn: 'set-view',
  viewChanged: 'host:view-changed',
  viewChangedToPanel: 'view-changed',
  padNav: 'pad:nav',
  mediaItems: 'media:items',
  mediaInfo: 'media:info',
  pickPackFolder: 'media:pick-pack',
  clearPackFolder: 'media:clear-pack',
  addOwnFolder: 'media:add-own',
  removeOwnFolder: 'media:remove-own',
  myMediaState: 'mymedia:state',
  myMediaRescan: 'mymedia:rescan',
  myMediaAdd: 'mymedia:add',
  myMediaCancel: 'mymedia:cancel',
  myMediaOpenFolder: 'mymedia:open-folder',
  myMediaRemove: 'mymedia:remove',
  myMediaProgress: 'mymedia:progress',
  credits: 'media:credits',
  packsSettings: 'packs:settings',
  packsSetDownloads: 'packs:set-downloads',
  packsFirstRunDone: 'packs:first-run-done',
  packsStatus: 'packs:status',
  packsCheck: 'packs:check',
  packInstall: 'packs:install',
  packCancel: 'packs:cancel',
  packRemove: 'packs:remove',
  packVerify: 'packs:verify',
  packCopyFromFolder: 'packs:copy-folder',
  packProgress: 'packs:progress',
  qaTamper: 'qa:tamper',
  updatesState: 'updates:state',
  updatesSetEnabled: 'updates:set-enabled',
  updatesCheck: 'updates:check',
  updatesDownload: 'updates:download',
  updatesInstall: 'updates:install',
  updatesOpenPage: 'updates:open-page',
  updatesPush: 'updates:push',
  padNavToPanel: 'pad:nav-panel',
  syncReady: 'sync:ready',
  syncRevealed: 'sync:revealed',
  syncStart: 'sync:start',
  syncStop: 'sync:stop',
  lanHostStart: 'lan:host-start',
  lanHostStop: 'lan:host-stop',
  lanStatus: 'lan:status',
  lanStatusPush: 'lan:status-push',
  lanJoin: 'lan:join',
  lanLeave: 'lan:leave',
  lanSyncRun: 'lan:sync-run',
  lanStopRun: 'lan:stop-run',
  lanPublishState: 'lan:publish-state',
  remoteCommand: 'lan:remote-command',
  playlistsLoad: 'playlists:load',
  playlistsSave: 'playlists:save',
  scorecardLoad: 'scorecard:load',
  scorecardSave: 'scorecard:save',
  scorecardAdd: 'scorecard:add',
  scorecardChanged: 'scorecard:changed',
  scorecardExport: 'scorecard:export',
  scorecardImport: 'scorecard:import',
  cameraProfilesLoad: 'camera-profiles:load',
  cameraProfilesSave: 'camera-profiles:save',
  testPrompt: 'quick:prompt',
  testPromptIn: 'quick:prompt-in',
  promptAnswer: 'quick:answer',
  promptAnswerToPanel: 'quick:answer-panel',
  testLogToPanel: 'host:log-panel',
  reportSave: 'report:save',
  showInFolder: 'report:show',
  modesList: 'modes:list',
  modesApply: 'modes:apply',
  modesAnswer: 'modes:answer',
  modesRevert: 'modes:revert',
  modesPrompt: 'modes:prompt',
  modesOutcome: 'modes:outcome',
  linkGet: 'link:get',
  swapRequest: 'swap:request',
  swapReport: 'swap:report',
  swapReportTest: 'swap:report-test',
  swapStatus: 'swap:status',
  swapMoved: 'swap:moved',
  swapDisplayMoved: 'swap:display-moved',
  swapNotice: 'swap:notice',
  saveImage: 'image:save',
  powerEnabled: 'power:enabled',
  powerSetEnabled: 'power:set-enabled',
  powerCheck: 'power:check',
  powerStart: 'power:start',
  powerStop: 'power:stop',
  powerGpu: 'power:gpu',
  powerEvent: 'power:event',
} as const;
