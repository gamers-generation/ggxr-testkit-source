// SPDX-License-Identifier: GPL-3.0-only
import type { Flavor, TestEntry, TestManifest, TestModule } from '../types';

/** Registry entry: a test or a suite. Tests listed as a view of a suite are `hidden` (not listed) but stay loadable by id. */
export interface RegistryEntry extends TestEntry {
  hidden: boolean;
  /** Id of the suite this test is a view of. */
  parentSuite?: string;
}

/** A suite is a manifest with a `views` array and no index.ts. */
export const isSuite = (e: { manifest: TestManifest }): boolean => Array.isArray(e.manifest.views) && e.manifest.views.length > 0;

type ModuleLoader = () => Promise<unknown>;
type Warn = (msg: string) => void;

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

/** Folder part of a glob key, e.g. '../tests/static/solid-color/manifest.json' -> '../tests/static/solid-color'. */
function folderOf(key: string): string {
  return key.slice(0, key.lastIndexOf('/'));
}

/**
 * Pure registry builder: validates manifests, pairs them with their module loader by folder,
 * filters by flavour and sorts by category then title.
 * `manifests`: glob key -> parsed manifest. `modules`: glob key of index.ts -> lazy import.
 */
export function buildRegistry(
  manifests: Record<string, unknown>,
  modules: Record<string, ModuleLoader>,
  flavor: Flavor,
  warn: Warn = (m) => console.warn(m),
): RegistryEntry[] {
  const moduleByFolder = new Map<string, ModuleLoader>();
  for (const [key, loader] of Object.entries(modules)) moduleByFolder.set(folderOf(key), loader);

  const seen = new Set<string>();
  const entries: RegistryEntry[] = [];
  const flavouredOut = new Set<string>();

  for (const [key, raw] of Object.entries(manifests).sort(([a], [b]) => a.localeCompare(b))) {
    const folder = folderOf(key);
    const folderName = folder.slice(folder.lastIndexOf('/') + 1);
    const m = raw as Partial<TestManifest> | null;

    if (!m || typeof m !== 'object') {
      warn(`[loader] ${key}: manifest is not an object, skipped`);
      continue;
    }
    if (!isNonEmptyString(m.id) || !isNonEmptyString(m.title) || !isNonEmptyString(m.category)) {
      warn(`[loader] ${key}: manifest needs id, title and category, skipped`);
      continue;
    }
    if (m.id !== folderName) {
      warn(`[loader] ${key}: id "${m.id}" does not match folder "${folderName}", skipped`);
      continue;
    }
    if (m.params !== undefined && !Array.isArray(m.params)) {
      warn(`[loader] ${key}: params must be an array, skipped`);
      continue;
    }
    if (seen.has(m.id)) {
      warn(`[loader] ${key}: duplicate id "${m.id}", skipped`);
      continue;
    }
    if (m.views !== undefined && (!Array.isArray(m.views) || !m.views.every(isNonEmptyString))) {
      warn(`[loader] ${key}: views must be an array of ids, skipped`);
      continue;
    }
    if (flavor === 'public' && (m.flavor === 'local' || (m.flavor as string) === 'private')) { flavouredOut.add(m.id); continue; } // silently dropped from public builds

    // Suite: views only, no index.ts needed. Views are validated after all entries are known.
    if (Array.isArray(m.views) && m.views.length > 0) {
      seen.add(m.id);
      const suiteManifest = m as TestManifest;
      entries.push({
        manifest: { ...suiteManifest, views: [...(m.views as string[])] },
        hidden: false,
        async load(): Promise<TestModule> { throw new Error(`"${suiteManifest.id}" is a suite; load one of its views`); },
      });
      continue;
    }

    const load = moduleByFolder.get(folder);
    if (!load) {
      warn(`[loader] ${key}: no index.ts next to manifest, skipped`);
      continue;
    }
    seen.add(m.id);
    const manifest = m as TestManifest;
    entries.push({
      manifest,
      hidden: false,
      async load() {
        const mod = (await load()) as { default?: TestModule };
        if (!mod.default || typeof mod.default.mount !== 'function') {
          throw new Error(`test "${manifest.id}" has no default-exported TestModule`);
        }
        return mod.default;
      },
    });
  }

  validateSuites(entries, flavouredOut, warn);

  return entries.sort(
    (a, b) =>
      a.manifest.category.localeCompare(b.manifest.category) || a.manifest.title.localeCompare(b.manifest.title),
  );
}

/**
 * Suite validation (mutates `entries`): every view id must exist (views removed by the public flavour are dropped silently),
 * a suite cannot be a view of another suite, and no test may be in two suites (the first suite in id order wins).
 * Suites left with no views are removed. Surviving views are marked hidden and point at their suite.
 */
function validateSuites(entries: RegistryEntry[], flavouredOut: ReadonlySet<string>, warn: Warn): void {
  const byId = new Map(entries.map((e) => [e.manifest.id, e]));
  const owner = new Map<string, string>();
  const suites = entries.filter(isSuite).sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  for (const s of suites) {
    const kept: string[] = [];
    for (const id of s.manifest.views ?? []) {
      const v = byId.get(id);
      if (!v) { if (!flavouredOut.has(id)) warn(`[loader] suite "${s.manifest.id}": view "${id}" does not exist, dropped`); continue; }
      if (isSuite(v)) { warn(`[loader] suite "${s.manifest.id}": view "${id}" is itself a suite (no nesting), dropped`); continue; }
      const other = owner.get(id);
      if (other) { warn(`[loader] suite "${s.manifest.id}": view "${id}" is already in suite "${other}", dropped`); continue; }
      owner.set(id, s.manifest.id);
      kept.push(id);
    }
    s.manifest = { ...s.manifest, views: kept };
  }
  for (const s of suites) {
    if ((s.manifest.views ?? []).length === 0) {
      warn(`[loader] suite "${s.manifest.id}" has no usable views, skipped`);
      entries.splice(entries.indexOf(s), 1);
    }
  }
  for (const [id, suiteId] of owner) {
    const v = byId.get(id);
    const s = byId.get(suiteId);
    if (v && s && entries.includes(s)) { v.hidden = true; v.parentSuite = suiteId; }
  }
}

/** Discover all plug-in tests bundled with the app (Vite globs; lazy-loaded modules). */
export function discoverTests(flavor: Flavor = __GGXR_FLAVOR__): RegistryEntry[] {
  const manifests = import.meta.glob('../tests/*/*/manifest.json', { eager: true, import: 'default' });
  const modules = import.meta.glob('../tests/*/*/index.ts');
  return buildRegistry(manifests, modules as Record<string, ModuleLoader>, flavor);
}
