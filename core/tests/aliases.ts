// SPDX-License-Identifier: GPL-3.0-only
// The one table of ids from 0.1.4 and earlier. Everywhere a stored or received id is read (favourites, recents,
// playlists, scorecards, search, LAN messages, Quick check, the loader, the Android shim) goes through here.
// Pure: no DOM, no Electron, no globs, so the main process can use it too.
import type { Gesture } from '../types';

export type Params = Record<string, unknown>;

export interface Ref { testId: string; view?: string; params?: Params }

export interface Resolved extends Ref {
  /** The old test id whose params were translated (live param messages for it need translating too). */
  from?: string;
}

export interface Alias {
  /** Entry (suite) the old id lives in, and the view inside it. */
  entry: string;
  view: string;
  /** Old title, so search still finds it. */
  was: string;
  /** Added when an old reference does not say otherwise. */
  defaults?: Params;
  /** Renames the params that are present. */
  translate?: (p: Params) => Params;
}

const at = (entry: string, view: string, was: string, more: Pick<Alias, 'defaults' | 'translate'> = {}): Alias => ({ entry, view, was, ...more });

/** Mura's field numbers (param `view`, 0-9) as Uniformity `level` values; Grey 128 is the 50% level. */
export const MURA_LEVELS = ['grey16', 'grey32', 'grey64', '50', 'red32', 'green32', 'blue32', 'red64', 'green64', 'blue64'] as const;

function mura(p: Params): Params {
  if (!('view' in p)) return p;
  const { view, ...rest } = p;
  const value = MURA_LEVELS[Number(view)];
  return value ? { ...rest, level: value } : rest;
}

function stray(p: Params): Params {
  if (!('variant' in p)) return p;
  const { variant, ...rest } = p;
  return { ...rest, inverse: variant === 'black-on-white' };
}

/** Old test ids: merged ones, and tests that are now a view of an entry. */
export const TEST_ALIASES: Readonly<Record<string, Alias>> = {
  // merged into another test
  'solid-color': at('pixels', 'dead-pixel-hunt', 'Solid colour', { defaults: { color: '#ff0000', loupe: false } }),
  'mura-burnin': at('uniformity-black', 'uniformity', 'Mura and burn-in fields', { defaults: { level: 'grey16', zones: false }, translate: mura }),
  'chromatic-aberration': at('geometry-reflections', 'geometry', 'Chromatic aberration grid', { defaults: { pattern: 'chromatic-aberration' } }),
  'stray-light': at('geometry-reflections', 'reflections', 'Stray light and bloom', { defaults: { shape: 'stray', inverse: false }, translate: stray }),
  'gamut-hdr-info': at('colour-check', 'wide-colour', 'Gamut and HDR indicator'),
  // the old Dead-pixel hunt always had its loupe
  'dead-pixel-hunt': at('pixels', 'dead-pixel-hunt', 'Dead-pixel hunt', { defaults: { loupe: true } }),
  // unchanged tests, now a view of an entry
  'stuck-pixel-fixer': at('pixels', 'stuck-pixel-fixer', 'Stuck-pixel fixer'),
  'uniformity': at('uniformity-black', 'uniformity', 'Uniformity greys'),
  'near-black-white': at('uniformity-black', 'near-black-white', 'Near-black and white clipping'),
  'image-retention': at('uniformity-black', 'image-retention', 'Image retention'),
  'apl-windows': at('hdr-brightness', 'apl-windows', 'APL / ABL windows'),
  'hdr-patterns': at('hdr-brightness', 'hdr-patterns', 'HDR patterns (video)'),
  'color-bars': at('colour-check', 'color-bars', 'Colour bars and skin tones'),
  'gradients': at('colour-check', 'gradients', 'Gradients and banding'),
  'gamma-check': at('colour-check', 'gamma-check', 'Gamma check'),
  'chart-native': at('sharpness-text', 'chart-native', 'Native chart (device pixels)'),
  'edge-sharpness': at('sharpness-text', 'edge-sharpness', 'Edge-to-edge sharpness'),
  'text-clarity': at('sharpness-text', 'text-clarity', 'Text clarity and desktop mock'),
  'line-pairs': at('sharpness-text', 'line-pairs', '1 px checkerboard and chroma'),
  'geometry': at('geometry-reflections', 'geometry', 'Geometry and overscan'),
  'reflections': at('geometry-reflections', 'reflections', 'Reflections and ghosts'),
  'fov-overlay': at('field-of-view', 'fov-overlay', 'FOV measurement (overlay)'),
  'fov-camera': at('field-of-view', 'fov-camera', 'FOV measurement (camera)'),
  'pursuit': at('motion-clarity', 'pursuit', 'Pursuit (GG badge)'),
  'persistence': at('motion-clarity', 'persistence', 'Ghosting and persistence'),
  'sync-track': at('motion-clarity', 'sync-track', 'Pursuit-camera sync track'),
  'refresh-meter': at('frame-timing', 'refresh-meter', 'Refresh meter'),
  'frame-skip-grid': at('frame-timing', 'frame-skip-grid', 'Frame-skip grid'),
  'cadence-24p': at('frame-timing', 'cadence-24p', 'Cadence and judder (24p)'),
  'vrr-sweep': at('frame-timing', 'vrr-sweep', 'VRR frame-pacing sweep'),
  'music-player': at('audio-check', 'music-player', 'Music player'),
  'audio-signals': at('audio-check', 'audio-signals', 'Audio signals'),
  'spl-log': at('audio-check', 'spl-log', 'SPL log'),
};

/**
 * Old suite ids: the entry that replaces each, and the view it opened when none was named. A named view decides the
 * entry by itself (Sharpness & geometry is split in two).
 */
export const SUITE_ALIASES: Readonly<Record<string, { entry: string; view: string; was: string }>> = {
  'colour-check': { entry: 'colour-check', view: 'color-bars', was: 'Colour' },
  'gradients-gamma': { entry: 'colour-check', view: 'gradients', was: 'Gradients & gamma' },
  'glare-reflections': { entry: 'geometry-reflections', view: 'reflections', was: 'Glare & reflections' },
  'sharpness-geometry': { entry: 'sharpness-text', view: 'line-pairs', was: 'Sharpness & geometry' },
  'uniformity-black': { entry: 'uniformity-black', view: 'uniformity', was: 'Uniformity & black level' },
  'frame-timing': { entry: 'frame-timing', view: 'refresh-meter', was: 'Frame timing' },
  'motion-clarity': { entry: 'motion-clarity', view: 'pursuit', was: 'Motion clarity' },
  'audio-check': { entry: 'audio-check', view: 'audio-signals', was: 'Audio' },
};

const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined =>
  (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);

/** Translate params meant for the old test `from` (also partial updates). Unknown `from`: unchanged. */
export function aliasParams(from: string | undefined, params: Params): Params {
  const a = from === undefined ? undefined : own(TEST_ALIASES, from);
  return a?.translate ? a.translate(params) : params;
}

function viaTest(a: Alias, from: string, params: Params | undefined): Resolved {
  const out: Resolved = { testId: a.entry, view: a.view };
  if (a.defaults || a.translate) {
    out.params = { ...(a.defaults ?? {}), ...aliasParams(from, params ?? {}) };
    out.from = from;
  } else if (params) out.params = params;
  return out;
}

/**
 * Any reference, old or new, as the entry, view and params it means now. Resolving twice gives the same answer.
 * Ids that are not in the table (new entries, standalone tests) come back unchanged.
 */
export function resolveRef(ref: Ref): Resolved {
  const suite = own(SUITE_ALIASES, ref.testId);
  if (suite) {
    const view = ref.view || suite.view;
    // Views of a suite never carried the "direct" defaults of dead-pixel-hunt: it was in no old suite.
    const a = view === 'dead-pixel-hunt' ? undefined : own(TEST_ALIASES, view);
    if (a) return viaTest(a, view, ref.params);
    return { testId: suite.entry, view, ...(ref.params ? { params: ref.params } : {}) };
  }
  const test = own(TEST_ALIASES, ref.testId);
  if (test) return viaTest(test, ref.testId, ref.params);
  // A new entry naming a view that has since been merged away.
  const a = ref.view && ref.view !== 'dead-pixel-hunt' ? own(TEST_ALIASES, ref.view) : undefined;
  if (a && a.entry === ref.testId) return viaTest(a, ref.view!, ref.params);
  return { testId: ref.testId, ...(ref.view ? { view: ref.view } : {}), ...(ref.params ? { params: ref.params } : {}) };
}

/** The list entry an id belongs to now (favourites, recents, the remote's "open"). */
export const entryIdOf = (id: string): string => resolveRef({ testId: id }).testId;

/** The test an id means now (scorecard entries are filed under the test that ran). */
export function testIdOf(id: string): string {
  const r = resolveRef({ testId: id });
  return r.view ?? r.testId;
}

export type ViewRequest =
  | { kind: 'switch'; view: string; params?: Params; from?: string }
  /** The view moved to another entry: run it from there. */
  | { kind: 'run'; testId: string };

/** A "switch view" message for the running suite, possibly with a view id from an older version. null = ignore. */
export function viewRequest(suiteId: string, views: readonly string[], id: string): ViewRequest | null {
  if (views.includes(id)) return { kind: 'switch', view: id };
  const r = resolveRef({ testId: suiteId, view: id });
  if (r.testId === suiteId && r.view && views.includes(r.view)) {
    return { kind: 'switch', view: r.view, ...(r.params ? { params: r.params } : {}), ...(r.from ? { from: r.from } : {}) };
  }
  return own(TEST_ALIASES, id) && entryIdOf(id) !== suiteId ? { kind: 'run', testId: id } : null;
}

/** A stored favourites or recents list with old ids replaced; order kept, duplicates removed. */
export function migrateIds(list: readonly string[]): string[] {
  return [...new Set(list.map(entryIdOf))];
}

// ---- the other direction: a current reference as an older version (0.1.3 / 0.1.4) knows it --------------------------
// Used by LAN sync when the other device is older. Only exact equivalents: the old test draws the same screen.

/** The views of each entry that is a suite, in manifest order (the first is what opens when none is named). */
export const ENTRY_VIEWS: Readonly<Record<string, readonly string[]>> = {
  'pixels': ['dead-pixel-hunt', 'stuck-pixel-fixer'],
  'uniformity-black': ['uniformity', 'near-black-white', 'image-retention'],
  'hdr-brightness': ['apl-windows', 'hdr-patterns'],
  'colour-check': ['color-bars', 'gradients', 'gamma-check', 'wide-colour'],
  'sharpness-text': ['chart-native', 'edge-sharpness', 'text-clarity', 'line-pairs'],
  'geometry-reflections': ['geometry', 'reflections'],
  'field-of-view': ['fov-overlay', 'fov-camera'],
  'touch-test': ['touch-dead-spots', 'touch-multi'],
  'motion-clarity': ['pursuit', 'persistence', 'sync-track'],
  'frame-timing': ['refresh-meter', 'frame-skip-grid', 'cadence-24p', 'vrr-sweep'],
  'audio-check': ['music-player', 'audio-signals', 'spl-log'],
};

/** Every test (not suite) id of 0.1.3. */
export const LEGACY_TEST_IDS: ReadonlySet<string> = new Set([
  ...Object.keys(TEST_ALIASES), 'sbs-3d', 'dimming-steps', 'movie-player', 'patch-sequencer', 'latency-flash', 'sync-slate',
]);

export interface OldRef {
  testId: string;
  params: Params;
  /** Gestures not to pass on: they change nothing visible on the current side. */
  skipGestures?: readonly Gesture[];
  /** Gestures after which the old test would no longer show the same thing. */
  stopGestures?: readonly Gesture[];
}

const OLD_UNIFORMITY_LEVELS = ['5', '10', '20', '50', '75', '100'];
const OLD_HUNT_COLORS = ['#ff0000', '#00ff00', '#0000ff', '#00ffff', '#ff00ff', '#ffff00', '#ffffff', '#000000'];
const STEP_GESTURES: readonly Gesture[] = ['swipe-left', 'swipe-right', 'tap'];

const pick = (p: Params, keys: readonly string[]): Params => Object.fromEntries(keys.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));

function hexColor(v: unknown): string {
  const m = typeof v === 'string' ? /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim()) : null;
  if (!m) return '#ffffff';
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${h.toLowerCase()}`;
}

/** The 0.1.3 test and params that show what (entry, view, params) shows now; null = 0.1.3 has no such screen. */
export function oldRef(testId: string, view: string | undefined, params: Params): OldRef | null {
  const id = view ?? testId;
  // "My media" playlists came after 0.1.3: an older app would play a different clip, or pack music instead.
  if (params.syncList !== undefined || ((id === 'movie-player' || id === 'music-player') && params.filter === 'own')) return null;
  // 0.2.0's Movie player "All" leaves out test patterns, so an older app would start on a different clip.
  if (id === 'movie-player' && (params.filter ?? 'all') === 'all') return null;
  switch (id) {
    case 'dead-pixel-hunt': {
      const color = hexColor(params.color);
      if (params.loupe !== true) return { testId: 'solid-color', params: { color }, skipGestures: ['swipe-up', 'swipe-down', 'long-press'] };
      if (!OLD_HUNT_COLORS.includes(color)) return null;
      return { testId: id, params: { color, ...pick(params, ['zoom', 'exportMarks', 'clearMarks']) } };
    }
    case 'uniformity': {
      const level = String(params.level ?? '50');
      const zones = params.zones === true;
      // The level list grew, so stepping no longer lands on the same field.
      if (OLD_UNIFORMITY_LEVELS.includes(level)) return { testId: id, params: { level, zones }, stopGestures: STEP_GESTURES };
      const field = (MURA_LEVELS as readonly string[]).indexOf(level);
      if (field < 0 || zones) return null;
      return { testId: 'mura-burnin', params: { view: field }, stopGestures: [...STEP_GESTURES, 'swipe-up', 'swipe-down'] };
    }
    case 'geometry':
      return params.pattern === 'chromatic-aberration'
        ? { testId: 'chromatic-aberration', params: pick(params, ['spacing']) }
        : { testId: id, params: pick(params, ['cell']) };
    case 'reflections':
      return params.shape === 'stray'
        ? { testId: 'stray-light', params: { variant: params.inverse === true ? 'black-on-white' : 'white-on-black', ...pick(params, ['width', 'height']) } }
        : { testId: id, params: pick(params, ['shape', 'size', 'pos', 'brightness']) };
    default:
      return LEGACY_TEST_IDS.has(id) ? { testId: id, params: { ...params } } : null;
  }
}
