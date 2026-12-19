// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { testEffects } from '../../core/runner/gamepad';
import { launcherEffects, outputActions, StickSender, stepId } from './launcher-pad';
import { stepView } from './output-protocol';

describe('launcherEffects', () => {
  it('D-pad moves focus, A activates, X/B and LB/RB change tab, Start and Select jump', () => {
    expect(launcherEffects(['up', 'down', 'left', 'right', 'a', 'x', 'b', 'lb', 'rb', 'start', 'select', 'y', 'close'])).toEqual([
      { kind: 'focus', dir: 'up' }, { kind: 'focus', dir: 'down' }, { kind: 'focus', dir: 'left' }, { kind: 'focus', dir: 'right' },
      { kind: 'activate' }, { kind: 'tab', delta: -1 }, { kind: 'tab', delta: 1 }, { kind: 'tab', delta: -1 }, { kind: 'tab', delta: 1 },
      { kind: 'goto', tab: 'tests' }, { kind: 'goto', tab: 'controller' }, { kind: 'goto', tab: 'tests' },
    ]);
  });
});

describe('stepId', () => {
  it('wraps and refuses unknown ids', () => {
    expect(stepId(['a', 'b', 'c'], 'c', 1)).toBe('a');
    expect(stepId(['a', 'b', 'c'], 'a', -1)).toBe('c');
    expect(stepId(['a', 'b', 'c'], 'zz', 1)).toBeNull();
    expect(stepId(['a'], 'a', 1)).toBeNull();
    expect(stepId(['a', 'b'], null, 1)).toBeNull();
  });
});

describe('outputActions (a test on the glasses driven from the phone)', () => {
  const plain = { suite: null, stepView };
  it('forwards swipes, tap, HUD and the alternate key to the output page', () => {
    const acts = outputActions(testEffects(['left', 'right', 'a', 'x', 'b', 'select', 'y'], false), plain);
    expect(acts).toEqual([
      { kind: 'send', msg: { t: 'gesture', gesture: 'swipe-right' } }, { kind: 'send', msg: { t: 'gesture', gesture: 'swipe-left' } },
      { kind: 'send', msg: { t: 'gesture', gesture: 'tap' } },
      { kind: 'send', msg: { t: 'gesture', gesture: 'swipe-right' } }, { kind: 'send', msg: { t: 'gesture', gesture: 'swipe-left' } },
      { kind: 'send', msg: { t: 'hud' } }, { kind: 'send', msg: { t: 'key', key: 't', code: 'KeyT' } },
    ]);
  });
  it('LB / RB step the test, or the views of a suite; close and Start stop the test', () => {
    expect(outputActions(testEffects(['lb', 'rb'], false), plain)).toEqual([{ kind: 'step', delta: -1 }, { kind: 'step', delta: 1 }]);
    const suite = { suite: ['v1', 'v2', 'v3'], view: 'v3', stepView };
    expect(outputActions(testEffects(['rb', 'lb'], false), suite)).toEqual([{ kind: 'send', msg: { t: 'view', view: 'v1' } }, { kind: 'send', msg: { t: 'view', view: 'v2' } }]);
    expect(outputActions(testEffects(['close', 'start'], false), plain)).toEqual([{ kind: 'stop' }, { kind: 'stop' }]);
  });
});

describe('StickSender', () => {
  it('sends at most every 33 ms, carries the time since the last message, and ends with one zero frame', () => {
    const s = new StickSender();
    const a = { lx: 0.5, ly: 0, rx: 0, ry: 0 };
    expect(s.next({ lx: 0, ly: 0, rx: 0, ry: 0 }, 0)).toBeNull();
    const m1 = s.next(a, 100);
    expect(m1).toMatchObject({ t: 'pad', lx: 0.5 });
    expect(s.next(a, 116)).toBeNull();
    const m2 = s.next(a, 140);
    expect(m2).toMatchObject({ t: 'pad', dtSec: 0.04 });
    const z = s.next({ lx: 0, ly: 0, rx: 0, ry: 0 }, 150);
    expect(z).toMatchObject({ t: 'pad', lx: 0 });
    expect(s.next({ lx: 0, ly: 0, rx: 0, ry: 0 }, 200)).toBeNull();
  });
});
