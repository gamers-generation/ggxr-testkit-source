// SPDX-License-Identifier: GPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { testEffects } from '../../core/runner/gamepad';
import { launcherBack, launcherEffects, outputActions, StickSender, stepId, type LauncherBack } from './launcher-pad';
import { stepView } from './output-protocol';

describe('launcherEffects', () => {
  it('D-pad moves focus, A activates, B and Y go back, LB/RB change tab, Start and Select jump, X does nothing', () => {
    expect(launcherEffects(['up', 'down', 'left', 'right', 'ok', 'x', 'back', 'y', 'lb', 'rb', 'alt', 'start', 'select', 'close'])).toEqual([
      { kind: 'focus', dir: 'up' }, { kind: 'focus', dir: 'down' }, { kind: 'focus', dir: 'left' }, { kind: 'focus', dir: 'right' },
      { kind: 'activate' }, { kind: 'back' }, { kind: 'back' }, { kind: 'tab', delta: -1 }, { kind: 'tab', delta: 1 },
      { kind: 'goto', tab: 'tests' }, { kind: 'goto', tab: 'more' }, { kind: 'goto', tab: 'tests' },
    ]);
  });
});

describe('launcherBack (controller B / Y and Android Back)', () => {
  const idle: LauncherBack = { powerRunning: false, keepOpen: false, gate: false, engaged: false, layoutQuestion: false, fov: false, testRunning: null, tab: 'tests' };
  it('takes one step per press and does nothing on the Tests tab (never quits)', () => {
    expect(launcherBack(idle)).toBe('none');
    for (const tab of ['display', 'results', 'media', 'more']) expect(launcherBack({ ...idle, tab })).toBe('tests-tab');
  });
  it('closes what is on top first', () => {
    const all: LauncherBack = { powerRunning: true, keepOpen: true, gate: true, engaged: true, layoutQuestion: true, fov: true, testRunning: 'output', tab: 'more' };
    expect(launcherBack(all)).toBe('stop-power');
    expect(launcherBack({ ...all, powerRunning: false })).toBe('revert-mode');
    expect(launcherBack({ ...idle, gate: true, testRunning: 'output' })).toBe('cancel-gate');
    expect(launcherBack({ ...idle, engaged: true, tab: 'more' })).toBe('leave-control');
    expect(launcherBack({ ...idle, layoutQuestion: true })).toBe('skip-question');
    expect(launcherBack({ ...idle, testRunning: 'output' })).toBe('stop-output');
    expect(launcherBack({ ...idle, testRunning: 'local' })).toBe('stop-local');
    expect(launcherBack({ ...idle, fov: true, tab: 'results' })).toBe('close-fov');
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
    const acts = outputActions(testEffects(['left', 'right', 'a', 'x', 'b', 'select', 'alt'], false), plain);
    expect(acts).toEqual([
      { kind: 'send', msg: { t: 'gesture', gesture: 'swipe-right' } }, { kind: 'send', msg: { t: 'gesture', gesture: 'swipe-left' } },
      { kind: 'send', msg: { t: 'gesture', gesture: 'tap' } },
      { kind: 'send', msg: { t: 'gesture', gesture: 'swipe-right' } }, { kind: 'send', msg: { t: 'gesture', gesture: 'swipe-left' } },
      { kind: 'send', msg: { t: 'hud' } }, { kind: 'send', msg: { t: 'key', key: 't', code: 'KeyT' } },
    ]);
  });
  it('LB / RB step the test, or the views of a suite; Y, close and Start stop the test', () => {
    expect(outputActions(testEffects(['lb', 'rb'], false), plain)).toEqual([{ kind: 'step', delta: -1 }, { kind: 'step', delta: 1 }]);
    const suite = { suite: ['v1', 'v2', 'v3'], view: 'v3', stepView };
    expect(outputActions(testEffects(['rb', 'lb'], false), suite)).toEqual([{ kind: 'send', msg: { t: 'view', view: 'v1' } }, { kind: 'send', msg: { t: 'view', view: 'v2' } }]);
    expect(outputActions(testEffects(['y', 'close', 'start'], false), plain)).toEqual([{ kind: 'stop' }, { kind: 'stop' }, { kind: 'stop' }]);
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

describe('launcher tabs', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  it('are Tests, Display, Results, Media and More, each with its page', () => {
    const tabs = [...html.matchAll(/data-tab="([a-z]+)"/g)].map((m) => m[1]);
    expect(tabs).toEqual(['tests', 'display', 'results', 'media', 'more']);
    for (const t of tabs) expect(html).toContain(`id="page-${t}"`);
  });
  it('keep every former section, grouped', () => {
    const at = (id: string): number => html.indexOf(`id="${id}"`);
    const inPage = (page: string, next: string, ids: string[]): void => {
      for (const id of ids) { expect(at(id), id).toBeGreaterThan(at(page)); if (next) expect(at(id), id).toBeLessThan(at(next)); }
    };
    inPage('page-display', 'page-results', ['tab-display', 'tab-extdisplay']);
    inPage('page-results', 'page-media', ['tab-scores', 'tab-measure']);
    inPage('page-more', '', ['tab-controller', 'tab-connect', 'tab-about']);
  });
});
