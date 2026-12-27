// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { displayAt, showTouchpad } from './touchpad';

const displays = [{ id: 1, bounds: { x: 0, y: 0, width: 1280, height: 800 } }, { id: 2, bounds: { x: 1280, y: 0, width: 1920, height: 1080 } }];

describe('touch pad', () => {
  it('finds the display the panel is on', () => {
    expect(displayAt(displays, 640, 400)).toBe(1);
    expect(displayAt(displays, 1900, 500)).toBe(2);
    expect(displayAt(displays, -5000, 0)).toBeNull();
  });
  it('shows only while a test is open on another screen', () => {
    expect(showTouchpad(2, 1)).toBe(true);
    expect(showTouchpad(1, 1)).toBe(false);
    expect(showTouchpad(null, 1)).toBe(false);
    expect(showTouchpad(2, null)).toBe(false);
  });
});
