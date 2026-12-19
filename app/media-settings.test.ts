// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { parseSettings } from './media-settings';

describe('media settings: downloads', () => {
  it('are off by default', () => {
    expect(parseSettings(null)).toEqual({ ownFolders: [] });
    expect(parseSettings('{"downloadsEnabled":"yes"}').downloadsEnabled).toBeUndefined();
    expect(parseSettings('garbage').downloadsEnabled).toBeUndefined();
  });
  it('read back what was stored', () => {
    expect(parseSettings('{"downloadsEnabled":true,"downloadsNoticeSeen":true,"ownFolders":["a"]}')).toEqual({ ownFolders: ['a'], downloadsEnabled: true, downloadsNoticeSeen: true });
  });
});
