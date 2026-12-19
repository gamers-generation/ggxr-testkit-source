// SPDX-License-Identifier: GPL-3.0-only
// Small JSON stores in userData (playlists, scorecard, camera profiles). Atomic writes; a broken file reads as "empty".
import fs from 'node:fs';
import path from 'node:path';

export function readJsonFile(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Write to a temp file and rename, so a crash never leaves half a file. */
export function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

/** A file-backed list with a validator: load() always returns valid data, save() stores what the validator accepts. */
export class ListStore<T> {
  private cache: T[] | null = null;
  constructor(private readonly file: string, private readonly validate: (raw: unknown) => T[], private readonly wrap: (list: T[]) => unknown = (l) => l) {}

  load(): T[] {
    if (!this.cache) this.cache = this.validate(readJsonFile(this.file));
    return this.cache;
  }

  save(list: unknown): T[] {
    const clean = this.validate(list);
    this.cache = clean;
    try { writeJsonAtomic(this.file, this.wrap(clean)); } catch (err) { console.warn(`[store] could not write ${this.file}:`, String(err)); }
    return clean;
  }

  /** Replace the in-memory list and write it (used by main-side appends). */
  set(list: T[]): void { this.cache = list; try { writeJsonAtomic(this.file, this.wrap(list)); } catch (err) { console.warn(`[store] could not write ${this.file}:`, String(err)); } }
}

/** True when `target` is inside `root` (after resolving). */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
