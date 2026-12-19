// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { GestureRecognizer, gestureToKey, type RecognizedGesture } from './gestures';

function make(short = 1080) {
  const out: RecognizedGesture[] = [];
  const r = new GestureRecognizer({ shortSide: () => short }, (g) => out.push(g));
  return { r, out };
}
function drag(r: GestureRecognizer, x0: number, y0: number, x1: number, y1: number, ms: number, id = 1) {
  r.pointerDown(id, x0, y0, 0);
  r.pointerMove(id, (x0 + x1) / 2, (y0 + y1) / 2);
  r.pointerUp(id, x1, y1, ms);
}

describe('swipes', () => {
  it('recognises four directions (direction of finger travel)', () => {
    const { r, out } = make();
    drag(r, 500, 500, 400, 500, 200);
    drag(r, 500, 500, 600, 500, 200);
    drag(r, 500, 500, 500, 400, 200);
    drag(r, 500, 500, 500, 600, 200);
    expect(out).toEqual(['swipe-left', 'swipe-right', 'swipe-up', 'swipe-down']);
  });
  it('is not a swipe below 60 px', () => {
    const { r, out } = make();
    drag(r, 500, 500, 450, 500, 200);
    expect(out).toEqual([]);
  });
  it('uses 8% of the short side when that is smaller than 60 px', () => {
    const { r, out } = make(400); // 8% = 32 px
    drag(r, 100, 100, 60, 100, 200);
    expect(out).toEqual(['swipe-left']);
  });
  it('rejects slow drags (> 600 ms) and diagonal ones (axis ratio < 1.5)', () => {
    const { r, out } = make();
    drag(r, 500, 500, 300, 500, 700);
    drag(r, 500, 500, 600, 600, 200);
    expect(out).toEqual([]);
  });
  it('accepts a ratio just above 1.5', () => {
    const { r, out } = make();
    drag(r, 500, 500, 600, 566, 200); // ratio 100/66 > 1.5
    expect(out).toEqual(['swipe-right']);
  });
});

describe('tap and long-press', () => {
  it('tap: small and quick', () => {
    const { r, out } = make();
    r.pointerDown(1, 10, 10, 0);
    r.pointerUp(1, 12, 11, 120);
    expect(out).toEqual(['tap']);
  });
  it('slow release is not a tap', () => {
    const { r, out } = make();
    r.pointerDown(1, 10, 10, 0);
    r.pointerUp(1, 10, 10, 350);
    expect(out).toEqual([]);
  });
  it('long-press fires once at 700 ms and the release is silent', () => {
    const { r, out } = make();
    r.pointerDown(1, 10, 10, 0);
    r.tick(500);
    expect(out).toEqual([]);
    r.tick(720);
    r.tick(900);
    r.pointerUp(1, 10, 10, 1000);
    expect(out).toEqual(['long-press']);
  });
  it('no long-press if the pointer moved 10 px or more', () => {
    const { r, out } = make();
    r.pointerDown(1, 10, 10, 0);
    r.pointerMove(1, 30, 10);
    r.tick(800);
    expect(out).toEqual([]);
  });
});

describe('two fingers', () => {
  it('two-finger hold fires after 800 ms with little movement', () => {
    const { r, out } = make();
    r.pointerDown(1, 100, 100, 0);
    r.pointerDown(2, 200, 100, 50);
    r.tick(700);
    expect(out).toEqual([]);
    r.tick(860);
    r.tick(1200);
    expect(out).toEqual(['two-finger-hold']);
    r.pointerUp(1, 100, 100, 1300);
    r.pointerUp(2, 200, 100, 1300);
    expect(out).toEqual(['two-finger-hold']);
  });
  it('does not fire when the fingers move a lot, and never emits single gestures', () => {
    const { r, out } = make();
    r.pointerDown(1, 100, 100, 0);
    r.pointerDown(2, 200, 100, 10);
    r.pointerMove(1, 300, 100);
    r.tick(1000);
    r.pointerUp(1, 300, 100, 1100);
    r.pointerUp(2, 200, 100, 1100);
    expect(out).toEqual([]);
  });
  it('a second finger voids the first pointer swipe', () => {
    const { r, out } = make();
    r.pointerDown(1, 500, 500, 0);
    r.pointerDown(2, 700, 500, 20);
    r.pointerUp(2, 700, 500, 100);
    r.pointerUp(1, 300, 500, 200);
    expect(out).toEqual([]);
  });
  it('recovers for the next touch after all pointers lift', () => {
    const { r, out } = make();
    r.pointerDown(1, 0, 0, 0);
    r.pointerDown(2, 5, 5, 10);
    r.pointerUp(1, 0, 0, 20);
    r.pointerUp(2, 5, 5, 20);
    drag(r, 500, 500, 400, 500, 100, 3);
    expect(out).toEqual(['swipe-left']);
  });
});

describe('gestureToKey', () => {
  it('maps to the fallback keys', () => {
    expect(gestureToKey('swipe-left')).toEqual({ key: 'ArrowRight', code: 'ArrowRight' });
    expect(gestureToKey('swipe-right')?.key).toBe('ArrowLeft');
    expect(gestureToKey('swipe-up')?.key).toBe('ArrowUp');
    expect(gestureToKey('swipe-down')?.key).toBe('ArrowDown');
    expect(gestureToKey('tap')).toEqual({ key: ' ', code: 'Space' });
    expect(gestureToKey('long-press')).toBeNull();
  });
});
