// SPDX-License-Identifier: GPL-3.0-only
// HPDL — shared interfaces (owned by the lead; builders must match, not change).

export type TestCategory =
  | 'pixel' | 'clarity' | 'motion' | 'color' | 'hdr' | 'optics' | 'audio' | 'media';

/** touch: only listed when the display that shows the test has a touchscreen (core/tests/touch.ts).
 *  pack: plays files from the media pack, so the panel marks it when no pack is installed. */
export type TestNeed = 'hdr' | 'audio' | 'motion' | 'flash' | 'pack' | 'touch';

export type Flavor = 'local' | 'public';

/** Settings disclosure: `advanced` sits under "More options"; `showIf` hides a setting that has no effect unless another
 *  setting has this value (an array = any of these). */
export interface ParamDisclosure { advanced?: true; showIf?: { key: string; equals: unknown } }

/** Drives the auto-generated settings UI in the control panel. */
export type ParamSpec = ParamDisclosure & (
  | { key: string; label: string; type: 'number'; default: number; min?: number; max?: number; step?: number }
  | { key: string; label: string; type: 'boolean'; default: boolean }
  | { key: string; label: string; type: 'color'; default: string }            // '#rrggbb'
  | { key: string; label: string; type: 'select'; default: string; options: { value: string; label: string }[] }
  | { key: string; label: string; type: 'text'; default: string }
  /** A button, not a stored value: pressing it sends the key as true, then false. */
  | { key: string; label: string; type: 'action' }
);

export interface TestManifest {
  id: string; title: string;
  category: TestCategory;
  needs?: TestNeed[];
  params?: ParamSpec[];            // drive the auto-generated settings UI
  flavor?: 'both' | 'local';       // default 'both' ('private' is still read as 'local')
  /** For the person testing: what it shows, how to use it, what to look for (Info). No code values or API names. */
  description?: string;
  /** For contributors: the exact geometry, colour codes and logging. Not shown in the app; the unit tests check it. */
  spec?: string;
  /** One plain sentence under the title (panel). The full description stays under Info. */
  summary?: string;
  hotkeys?: Record<string, string>; // key -> human description
  /** Suite: a merged test made of other tests shown as views (ids, in order). A suite has no index.ts.
   *  Tests listed in any suite's `views` are hidden from the panel list but stay loadable by id. */
  views?: string[];
}

export interface TestModule {
  mount(el: HTMLElement, ctx: TestContext): void | Promise<void>;
  update?(params: Record<string, unknown>): void;
  /** Optional key handling while the test is active (e.g. colour cycling). Return true if handled. */
  key?(e: KeyboardEvent): boolean;
  /** Optional touch/swipe handling (test window or panel touch pad). Return true if handled.
   *  Convention: 'swipe-left' = next, 'swipe-right' = previous. */
  gesture?(g: Gesture): boolean;
  /** Optional analog controller input, called every frame while a stick is out of its dead zone (sticks are dead-zoned and
   *  rescaled to -1..1, y down is positive). A module that defines this owns the left stick: it no longer acts as a D-pad.
   *  Return true if used. Buttons arrive as gestures / keys. */
  pad?(e: PadEvent): boolean;
  /** A timed measurement is running: why, as one sentence (Swap displays is blocked then). null = not measuring. */
  busy?(): string | null;
  /** Swap displays moved the running test to another display: start statistics about the display again. */
  displayChanged?(): void;
  /** Where the test is (media item and position), to continue on another screen (Android: ctx.resume there). */
  snapshot?(): Record<string, unknown> | null;
  /** The test reads raw touches itself: the runner's swipe, tap, long-press and two-finger-hold handling is off while it
   *  is mounted. Controller and panel-remote gestures still arrive; swipe-left / right step through the views. */
  rawTouch?: boolean;
  /** The test window is about to close (file a result now: a closed window never calls unmount). */
  closing?(): void;
  unmount(): void;
}

export interface PadEvent { lx: number; ly: number; rx: number; ry: number; dtSec: number }

export type Gesture = 'swipe-left' | 'swipe-right' | 'swipe-up' | 'swipe-down' | 'tap' | 'long-press';

/** Parsed from the display's EDID. All fields optional: EDIDs are often incomplete or fake. */
export interface DisplayIdentity {
  makerCode?: string;              // 3-letter PNP id, e.g. 'VIT', 'SAM'
  makerName?: string;              // e.g. 'VITURE', 'Samsung'
  productCode?: string;            // e.g. 'VIT0120'
  model?: string;                  // monitor name descriptor
  serialMasked?: string;           // never the full serial
  year?: number;
  reportedSizeCm?: { w: number; h: number };   // EDID physical size: show as "Reported size"
  nativeMode?: { width: number; height: number; hz: number };
  modes?: { width: number; height: number; hz: number }[];
  primaries?: { r: [number, number]; g: [number, number]; b: [number, number]; white: [number, number] };
  hdr?: { maxLuminance?: number; maxFrameAvg?: number; minLuminance?: number; eotfs?: string[] };
  isKnownXrGlasses?: boolean;
}

export interface DisplayInfo {
  width: number; height: number;   // CSS px of the test window
  dpr: number;                     // device pixel ratio (scaleFactor)
  hz: number;                      // reported refresh rate (0 if unknown)
  hdr: boolean;
  gamut: string;                   // 'srgb' | 'p3' | 'rec2020'
  /** The display showing the test has a touchscreen. */
  touch?: boolean;
  identity?: DisplayIdentity;
}

export interface TestContext {
  display: DisplayInfo;
  params: Record<string, unknown>;
  media(id: string): string;      // resolves from the active pack ('' if missing)
  /** Items of the active media pack (empty when no pack is installed). */
  mediaItems(filter?: { kind?: MediaKind; tag?: string; hdr?: boolean }): MediaItem[];
  hud(text: string): void;
  /** Close the test (an on-screen button). Absent outside the test window. */
  close?(): void;
  /** Show a HUD line for a moment even when the HUD is off. Absent outside the test window (unit tests). */
  flashHud?(text: string): void;
  log(event: string, data?: unknown): void;
  /** P4: shared time zero, in this window's performance.now() milliseconds (LAN sync and playlist steps).
   *  Tests with time-based content (motion, video, audio) use it as t=0 when set, so every synced device is in phase.
   *  It can be slightly in the future at mount (content waits for it). Undefined = start on your own clock as before. */
  startAtMs?: number;
  /** The snapshot() of the same test on the screen it was moved from. */
  resume?: Record<string, unknown>;
}

/** A test discovered by the plug-in loader. */
export interface TestEntry {
  manifest: TestManifest;
  load(): Promise<TestModule>;
}

// ---- Media packs (P3). media/packs/<flavor>/manifest.json ----
export type MediaKind = 'video' | 'audio' | 'image';

export interface MediaVariant {
  file: string;                    // pack-relative path
  codec: string;                   // 'hevc' | 'av1' | 'h264' | 'opus' | 'pcm' | 'aac' ...
  mime: string;                    // e.g. 'video/mp4; codecs="hvc1.2.4.L153.B0"' for canPlayType
  hdr: boolean;                    // true = HDR10 (PQ, BT.2020, 10-bit)
  width?: number; height?: number; fps?: number; bitDepth?: number;
  /** "My media" only: the file does not say whether it is HDR (hdr is then false). */
  hdrUnknown?: boolean;
  bytes: number;
}

export interface MediaItem {
  id: string;                      // stable, e.g. 'mv-<artist>-<song>-01' or 'pat-hdr-pq-ramp'
  title: string;                   // shown in the UI
  kind: MediaKind;
  purpose: string;                 // e.g. 'hdr-highlights', 'dark-scene', 'fine-detail', 'skin-tones', 'sweep', 'pink-noise'
  tags: string[];
  durationSec?: number;
  loop: boolean;
  variants: MediaVariant[];        // best first; the player picks the first one canPlayType/MediaCapabilities accepts
  licenseId: string;               // key into LICENSES.json for public items, 'local' otherwise (older packs say 'private')
  attribution?: string;            // required for CC-BY items
}

export interface MediaPackManifest {
  version: 1;
  flavor: Flavor;
  generated: string;               // ISO time
  items: MediaItem[];
}

// ---- P4 shootout (lead-owned). ----

/** Scorecard results are sent with ctx.log('score:<kind>', data). The main process files them under the
 *  current target display (see DeviceScorecard). Legacy events 'fov-result' and 'spl' are mapped too. */
export const SCORE_EVENT_PREFIX = 'score:';
export type ScoreKind = 'quick-check' | 'fov' | 'spl' | 'nits' | 'colour' | 'timing' | 'note' | 'mode' | 'link' | 'retention' | 'power' | 'touch';

/** Whether a value came from an instrument or timing (measured), was judged by eye (observed), or was worked out from
 *  sensors that do not measure it directly (estimated: battery and GPU power). */
export type ValueClass = 'measured' | 'observed' | 'estimated';

/** 'mode': a display mode change tried from the panel. `kept` = the user confirmed it stayed. */
export interface ModeResult {
  from: { w: number; h: number; hz: number };
  to: { w: number; h: number; hz: number };
  kept: boolean;
  measuredHz?: number;
}

/** 'link': what the video link negotiated (from the OS / GPU), not judged by eye. */
export interface LinkInfo {
  output: string;
  width: number; height: number; hz: number;
  bitsPerColor: number;
  hdr: boolean;
  sdrWhiteNits?: number;
  colorEncoding?: string;
}

/** 'retention': burn-in / image retention test, judged by eye, so always 'observed'. */
export interface RetentionResult {
  burnSec: number;
  blockPx: number;
  greyCode: number;
  matches: { atSec: number; step: number; deltaCode: number }[];
  ghostGoneSec: number | null;
  method: 'observed';
}

/** FOV result (PLAN 4.9). Method A = real-world overlay, B = camera photo, C = WebXR rulers (later). */
export interface FovResult {
  method: 'A' | 'B' | 'C';
  hDeg: number; vDeg: number; dDeg: number;
  /** Pixels per degree = horizontal px / hDeg. */
  ppd: number;
  screenPx: { w: number; h: number };
  /** Method B: half-angles from the optical axis to each edge (asymmetric optics show up here). */
  perEdgeDeg?: { left: number; right: number; top: number; bottom: number };
  /** Equivalent flat screen: diagonal inches at a viewing distance in metres. */
  equivalentScreen?: { diagIn: number; atM: number };
  readings?: number;
  /** Method B: residual error of the fit in degrees (quality indicator). */
  residualDeg?: number;
  cameraProfile?: string;
  notes?: string;
}

export interface ScoreEntry {
  id: string;                      // unique, e.g. ISO time + random
  at: string;                      // ISO time
  kind: ScoreKind;
  testId?: string;
  data: Record<string, unknown>;   // optional string tag (e.g. 'firmware 2.1') on any entry names its day group; FovResult for 'fov'; { db, weighting, signal, distanceCm } for 'spl'; free-form otherwise
}

export interface DeviceScorecard {
  /** Stable per device: productCode + masked serial when known, else display label + native resolution. */
  deviceKey: string;
  deviceName: string;              // editable, defaults to the display name
  identity?: DisplayIdentity;
  /** Spec-sheet values Kenzo types in, shown as "claimed" next to the measured ones. */
  claimed?: { fovDeg?: number; nits?: number; ppd?: number; hz?: number; notes?: string };
  entries: ScoreEntry[];
}

/** One step of a shootout playlist. */
export interface PlaylistStep {
  testId: string;                  // a test or suite id
  view?: string;                   // suite view
  params?: Record<string, unknown>;
  durationSec: number;             // 0 = wait for "next"
  label?: string;                  // overlay text; defaults to the test title
  slate?: boolean;                 // default true: sync slate (flash + beep) before this step
}

export interface Playlist {
  version: 1;
  id: string;
  title: string;
  steps: PlaylistStep[];
  /** Burned-in label for filming through the lens. */
  overlay: { show: boolean; corner: 'tl' | 'tr' | 'bl' | 'br'; deviceLabel: string; showClock: boolean };
  slate: { flash: boolean; beep: boolean; countdownSec: number };
}

/** A synchronised start, shared by the host, app clients and browser clients (LAN sync). */
export interface SyncRun {
  runId: string;
  testId: string;
  view?: string;
  params: Record<string, unknown>;
  /** When set, the test window shows the slate first; t=0 of the test is after the slate. */
  slate?: { flash: boolean; beep: boolean; countdownSec: number; label: string };
  overlay?: { text: string; corner: 'tl' | 'tr' | 'bl' | 'br'; showClock: boolean };
}

/** Clock estimate of a peer against the host (NTP-style, best of the low-RTT samples). */
export interface ClockEstimate { offsetMs: number; rttMs: number; samples: number; spreadMs: number }

// ---- Distribution (P4.5): media packs released as GitHub release assets ----
/**
 * pack-manifest.json, one per pack release. Every pack file is uploaded as its own release asset (flat name);
 * a file over 1.9 GB is split into byte-range parts. Download = each part with HTTP Range resume, SHA-256 per part,
 * then the joined file is checked against its own SHA-256 before it is moved into place.
 */
export interface PackReleaseFile {
  path: string;                    // pack-relative, forward slashes (same rules as MediaVariant.file); 'manifest.json' is one of them
  size: number;
  sha256: string;                  // lowercase hex of the whole file
  parts: { asset: string; size: number; sha256: string }[]; // in order; one part for files <= PACK_PART_MAX
}
export interface PackReleaseManifest {
  schema: 1;
  pack: Flavor;                    // which pack this is ('public' or 'local')
  version: string;                 // pack version, e.g. '2026.12.01'
  created: string;                 // ISO time
  totalBytes: number;
  files: PackReleaseFile[];
}
export const PACK_PART_MAX = 1_900_000_000;
export const PACK_MANIFEST_ASSET = 'pack-manifest.json';

/** Where the app looks for releases. owner/repo are filled in once Kenzo names the GitHub repos. */
export interface DistConfig {
  owner: string;                   // GitHub user/org ('' until set: update check and downloads are then unavailable)
  appRepo: string;                 // app releases (installers, zips, latest.yml)
  packsRepo: string;               // releases-only repo for public media packs
}

/** Status of one installed or available pack, shown in the pack manager. */
export interface PackStatus {
  pack: Flavor;
  installed: { version: string; dir: string; source: 'download' | 'folder' | 'bundled'; bytes: number } | null;
  available: { version: string; totalBytes: number; tag: string } | null;
  state: 'none' | 'installed' | 'update' | 'downloading' | 'verifying' | 'error';
  progress?: { doneBytes: number; totalBytes: number; bytesPerSec: number; file?: string };
  error?: string;
}
