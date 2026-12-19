// SPDX-License-Identifier: GPL-3.0-only
// Media settings stored in userData/settings.json (pure parse/serialise helpers).
export interface MediaSettings {
  /** Pack folder chosen by the user ("Media pack folder..."). */
  packDir?: string;
  /** "Add my own media folder..." folders. */
  ownFolders: string[];
  /** Pack downloads from GitHub. Off by default; nothing touches the network while it is off. */
  downloadsEnabled?: boolean;
  /** The one-line "the app will contact GitHub" notice has been shown. */
  downloadsNoticeSeen?: boolean;
  /** "Check for app updates". Off by default; separate from downloadsEnabled. */
  updateChecks?: boolean;
  /** Wall time (ms) of the last update check, for the 24 h start-up throttle. */
  lastUpdateCheck?: number;
  /** The first-run media prompt was answered (Download now, a folder, or Later): never shown again. */
  mediaPromptDone?: boolean;
}

export function parseSettings(raw: string | null | undefined): MediaSettings {
  const out: MediaSettings = { ownFolders: [] };
  if (!raw) return out;
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return out;
    const r = v as Record<string, unknown>;
    if (typeof r.packDir === 'string' && r.packDir) out.packDir = r.packDir;
    if (r.downloadsEnabled === true) out.downloadsEnabled = true;
    if (r.downloadsNoticeSeen === true) out.downloadsNoticeSeen = true;
    if (r.updateChecks === true) out.updateChecks = true;
    if (r.mediaPromptDone === true) out.mediaPromptDone = true;
    if (typeof r.lastUpdateCheck === 'number' && Number.isFinite(r.lastUpdateCheck)) out.lastUpdateCheck = r.lastUpdateCheck;
    if (Array.isArray(r.ownFolders)) out.ownFolders = [...new Set(r.ownFolders.filter((x): x is string => typeof x === 'string' && x.length > 0))];
  } catch { /* corrupt settings: start fresh */ }
  return out;
}

export function addOwnFolder(s: MediaSettings, dir: string): MediaSettings {
  const key = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
  return s.ownFolders.some((f) => key(f) === key(dir)) ? s : { ...s, ownFolders: [...s.ownFolders, dir] };
}

export function removeOwnFolder(s: MediaSettings, dir: string): MediaSettings {
  return { ...s, ownFolders: s.ownFolders.filter((f) => f !== dir) };
}
