// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { backStep, type BackState } from './padback';

const home: BackState = { engaged: false, dialog: false, menu: false, screen: 'start', focusInList: false, search: false };

describe('Back from every panel screen', () => {
  it('Home: nothing (never quits), except clearing a search', () => {
    expect(backStep(home)).toBe('none');
    expect(backStep({ ...home, focusInList: true })).toBe('none');
    expect(backStep({ ...home, search: true })).toBe('clear-search');
  });
  it('test page: to the list first, then Home', () => {
    expect(backStep({ ...home, screen: 'test' })).toBe('focus-list');
    expect(backStep({ ...home, screen: 'test', focusInList: true })).toBe('home');
  });
  it.each(['shootout', 'scorecard', 'quick'] as const)('%s: Home', (screen) => {
    expect(backStep({ ...home, screen })).toBe('home');
  });
  it('order: engaged control, dialog, menu, then the screen', () => {
    const all: BackState = { ...home, engaged: true, dialog: true, menu: true, screen: 'test' };
    expect(backStep(all)).toBe('leave-control');
    expect(backStep({ ...all, engaged: false })).toBe('close-dialog');
    expect(backStep({ ...all, engaged: false, dialog: false })).toBe('close-menu');
    expect(backStep({ ...all, engaged: false, dialog: false, menu: false })).toBe('focus-list');
  });
  it('a running power measurement is stopped before anything else', () => {
    expect(backStep({ ...home, powerRunning: true, dialog: true, screen: 'scorecard' })).toBe('stop-power');
  });
});
