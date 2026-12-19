// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ListStore, isInside, readJsonFile } from './stores';
import { parsePlaylists } from '../core/ui/playlist';
import { parseCards } from '../core/ui/scorecard';

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'ggxr-store-'));

describe('ListStore', () => {
  it('starts empty, validates on save and survives a reload', () => {
    const dir = tmp();
    const file = path.join(dir, 'playlists.json');
    const s = new ListStore(file, parsePlaylists, (l) => ({ version: 1, playlists: l }));
    expect(s.load()).toEqual([]);
    const saved = s.save([{ id: 'a', title: 'A', steps: [{ testId: 'solid-color', durationSec: 5 }, { bad: true }] }, { nope: 1 }]);
    expect(saved).toHaveLength(1);
    expect(saved[0].steps).toHaveLength(1);
    const again = new ListStore(file, parsePlaylists, (l) => ({ version: 1, playlists: l }));
    expect(again.load()).toEqual(saved);
    expect(fs.readdirSync(dir)).toEqual(['playlists.json']);
  });
  it('reads a broken file as empty', () => {
    const dir = tmp();
    const file = path.join(dir, 'scorecard.json');
    fs.writeFileSync(file, '{not json');
    expect(readJsonFile(file)).toBeNull();
    expect(new ListStore(file, parseCards).load()).toEqual([]);
  });
});

describe('isInside', () => {
  it('accepts children and rejects escapes', () => {
    const root = path.join(os.tmpdir(), 'reports');
    expect(isInside(root, path.join(root, 'a', 'b.html'))).toBe(true);
    expect(isInside(root, root)).toBe(true);
    expect(isInside(root, path.join(root, '..', 'x'))).toBe(false);
    expect(isInside(root, path.join(os.tmpdir(), 'reports-evil', 'x'))).toBe(false);
  });
});
