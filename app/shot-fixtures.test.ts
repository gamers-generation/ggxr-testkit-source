// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { FIXTURE_PACKS_DIR, fixturePacks, fixtureUpdates } from './shot-fixtures';

// The pack paths used to render as "C:UsersyouGGXR..." because they were typed with single backslashes in a JS string
// (the backslash escapes were swallowed). Fixture paths are now built with path.win32 so the separators are real.
describe('shot fixtures', () => {
  it('renders real Windows paths with their separators', () => {
    expect(FIXTURE_PACKS_DIR).toBe('D:\\kit\\media\\packs');
    const f = fixturePacks('default', 'local');
    expect(f.statuses.map((s) => s.installed?.dir)).toEqual(['D:\\kit\\media\\packs\\local', 'D:\\kit\\media\\packs\\public']);
    expect(f.settings.installDir).toBe('D:\\kit\\media\\packs');
  });
  it('has an update fixture per state', () => {
    for (const n of ['available', 'current', 'unconfigured', 'off', 'local', 'downloading', 'error']) expect(fixtureUpdates(n).version).toBe('0.1.0');
    expect(fixtureUpdates('local').mode).toBe('disabled');
  });
});
