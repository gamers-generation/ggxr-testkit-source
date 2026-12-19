// SPDX-License-Identifier: GPL-3.0-only
// Loads media/sources.json plus the private overlay's sources.json (private/media/sources.json) when it exists.
// A public checkout has no overlay: everything here must work without it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MEDIA = path.resolve(HERE, '..');
export const OVERLAY = path.resolve(MEDIA, '..', 'private', 'media');

const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return undefined;
  }
};

/** Public sources first, then overlay sources. Returns { sources, pathOverrides, overlaySources }. */
export function loadSources({ sourcesFile = path.join(MEDIA, 'sources.json'), overlayFile = path.join(OVERLAY, 'sources.json') } = {}) {
  const pub = readJson(sourcesFile);
  const over = overlayFile ? readJson(overlayFile) : undefined;
  const overlaySources = over?.sources ?? [];
  return { sources: [...(pub?.sources ?? []), ...overlaySources], pathOverrides: over?.pathOverrides ?? {}, overlaySources };
}

/** Source root: env GGXR_SOURCE_ROOT, else private/media/source-root.json, else media/source-root.local.json; null when none. */
export function sourceRoot({ env = process.env, overlayDir = OVERLAY, mediaDir = MEDIA } = {}) {
  if (env.GGXR_SOURCE_ROOT) return env.GGXR_SOURCE_ROOT;
  for (const f of [path.join(overlayDir, 'source-root.json'), path.join(mediaDir, 'source-root.local.json')]) {
    const r = readJson(f)?.root;
    if (r) return r;
  }
  return null;
}
