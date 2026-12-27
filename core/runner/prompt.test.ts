// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { QuickPrompt } from '../../app/shared';
import { promptKey, promptPad } from './prompt';

const yn: QuickPrompt = { id: 'a', step: '1 of 7', question: 'q', kind: 'yn', options: [], canBack: true };
const rating: QuickPrompt = { ...yn, kind: 'rating' };
const first: QuickPrompt = { ...yn, canBack: false };

describe('prompt keys', () => {
  it('yes / no', () => {
    expect(promptKey(yn, 'Y', -1)).toBe('y');
    expect(promptKey(yn, 'n', -1)).toBe('n');
    expect(promptKey(yn, '3', -1)).toBeNull();
    expect(promptKey(yn, 'Enter', -1)).toBeNull();
  });
  it('ratings 1 to 5, Enter confirms the pad selection', () => {
    expect(promptKey(rating, '4', -1)).toBe('4');
    expect(promptKey(rating, '6', -1)).toBeNull();
    expect(promptKey(rating, 'y', -1)).toBeNull();
    expect(promptKey(rating, 'Enter', 2)).toBe('3');
    expect(promptKey(rating, 'Enter', -1)).toBeNull();
  });
  it('skip and back', () => {
    expect(promptKey(yn, 'S', -1)).toBe('skip');
    expect(promptKey(yn, 'Backspace', -1)).toBe('back');
    expect(promptKey(first, 'Backspace', -1)).toBeNull();
  });
});

describe('prompt controller', () => {
  it('A = yes, B = no, X = skip, Y = back one question', () => {
    expect(promptPad(yn, ['a'], -1).answers).toEqual(['y']);
    expect(promptPad(yn, ['b'], -1).answers).toEqual(['n']);
    expect(promptPad(yn, ['x'], -1).answers).toEqual(['skip']);
    expect(promptPad(yn, ['y'], -1).answers).toEqual(['back']);
  });
  it('Y on the first question does nothing and does not reach the test (it would close the check)', () => {
    expect(promptPad(first, ['y'], -1)).toEqual({ answers: [], sel: -1, rest: [] });
  });
  it('D-pad picks 1..5 and A confirms; B does nothing in a rating', () => {
    let r = promptPad(rating, ['right'], -1);
    expect(r.sel).toBe(2);
    r = promptPad(rating, ['right', 'right', 'right'], r.sel);
    expect(r.sel).toBe(4);
    r = promptPad(rating, ['left'], r.sel);
    expect(r.sel).toBe(3);
    expect(promptPad(rating, ['a'], 3).answers).toEqual(['4']);
    expect(promptPad(rating, ['a'], -1).answers).toEqual([]);
    expect(promptPad(rating, ['b'], 3)).toEqual({ answers: [], sel: 3, rest: [] });
  });
  it('LB / RB and Start still reach the test', () => {
    expect(promptPad(yn, ['lb', 'a', 'rb', 'start'], -1)).toEqual({ answers: ['y'], sel: -1, rest: ['lb', 'rb', 'start'] });
    expect(promptPad(rating, ['lb'], -1).rest).toEqual(['lb']);
  });
});
