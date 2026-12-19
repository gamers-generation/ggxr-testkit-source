// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { spatialNext, type Box } from './padfocus';

const b = (x: number, y: number, w = 100, h = 40): Box => ({ x, y, w, h });
// 3 x 2 grid of tiles, reading order
const grid = [b(0, 0), b(120, 0), b(240, 0), b(0, 60), b(120, 60), b(240, 60)];

describe('spatialNext', () => {
  it('moves one tile in each direction', () => {
    expect(spatialNext(grid, 1, 'right')).toBe(2);
    expect(spatialNext(grid, 1, 'left')).toBe(0);
    expect(spatialNext(grid, 1, 'down')).toBe(4);
    expect(spatialNext(grid, 4, 'up')).toBe(1);
  });
  it('stays put (-1) at an edge', () => {
    expect(spatialNext(grid, 0, 'left')).toBe(-1);
    expect(spatialNext(grid, 2, 'right')).toBe(-1);
    expect(spatialNext(grid, 0, 'up')).toBe(-1);
    expect(spatialNext(grid, 5, 'down')).toBe(-1);
  });
  it('prefers the aligned neighbour over a nearer but offset one', () => {
    const boxes = [b(0, 0), b(10, 50), b(0, 200)];
    expect(spatialNext(boxes, 0, 'down')).toBe(1);
  });
  it('picks the first control in reading order when nothing is focused', () => {
    expect(spatialNext(grid, -1, 'down')).toBe(0);
    expect(spatialNext([b(0, 100), b(50, 0), b(0, 0)], -1, 'down')).toBe(2);
    expect(spatialNext([], 0, 'down')).toBe(-1);
  });
  it('does not jump to something mostly sideways', () => {
    expect(spatialNext([b(0, 0), b(500, 10)], 0, 'down')).toBe(-1);
  });
});
