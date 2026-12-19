// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { boundsVisible, centreOn, overlapArea, parseWindowState, restorableBounds } from './window-state';

const d1 = { x: 0, y: 0, width: 2560, height: 1440 };
const d2 = { x: 1266, y: 1440, width: 1536, height: 864 };

describe('boundsVisible', () => {
  it('accepts a window on a display', () => {
    expect(boundsVisible({ x: 100, y: 100, width: 1100, height: 750 }, [d1])).toBe(true);
  });
  it('rejects a window entirely off every display (unplugged monitor)', () => {
    expect(boundsVisible({ x: 5000, y: 200, width: 1100, height: 750 }, [d1, d2])).toBe(false);
    expect(boundsVisible({ x: -3000, y: 0, width: 1100, height: 750 }, [d1])).toBe(false);
  });
  it('rejects a window that only just touches a display edge', () => {
    expect(boundsVisible({ x: 2540, y: 100, width: 1100, height: 750 }, [d1])).toBe(false);
  });
  it('accepts a window partly off-screen with enough visible', () => {
    expect(boundsVisible({ x: 2000, y: 100, width: 1100, height: 750 }, [d1])).toBe(true);
  });
  it('is visible if it is on the second display', () => {
    expect(boundsVisible({ x: 1300, y: 1500, width: 800, height: 600 }, [d1, d2])).toBe(true);
  });
  it('no displays means not visible', () => {
    expect(boundsVisible({ x: 0, y: 0, width: 800, height: 600 }, [])).toBe(false);
  });
});

describe('helpers', () => {
  it('overlapArea', () => {
    expect(overlapArea({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 })).toBe(25);
    expect(overlapArea({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 })).toBe(0);
  });
  it('centreOn centres and clamps to the area', () => {
    expect(centreOn(d1, 1100, 750)).toEqual({ x: 730, y: 345, width: 1100, height: 750 });
    expect(centreOn({ x: 0, y: 0, width: 800, height: 600 }, 1100, 750)).toEqual({ x: 0, y: 0, width: 800, height: 600 });
  });
  it('parseWindowState is defensive', () => {
    expect(parseWindowState('{bad')).toEqual({});
    expect(parseWindowState(null)).toEqual({});
    expect(parseWindowState('{"bounds":{"x":1,"y":2,"width":0,"height":5}}')).toEqual({});
    expect(parseWindowState('{"bounds":{"x":1,"y":2,"width":30,"height":50},"maximized":true}')).toEqual({ bounds: { x: 1, y: 2, width: 30, height: 50 }, maximized: true });
  });
  it('restorableBounds only returns still-visible bounds', () => {
    expect(restorableBounds({ bounds: { x: 10, y: 10, width: 900, height: 600 } }, [d1])).toEqual({ x: 10, y: 10, width: 900, height: 600 });
    expect(restorableBounds({ bounds: { x: 9000, y: 10, width: 900, height: 600 } }, [d1])).toBeNull();
    expect(restorableBounds({}, [d1])).toBeNull();
  });
});
