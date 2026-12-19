// SPDX-License-Identifier: GPL-3.0-only
import { createStepModule, wrap } from '../_shared/stepper';
import { VIEWS, describeView, render, type NbwState } from './render';

const KEYS: Record<string, number> = { b: 0, w: 1, p: 2 };

const mod = createStepModule<NbwState>({
  logName: 'near-black-white',
  fromParams(p, prev) {
    const i = VIEWS.indexOf(p.view as (typeof VIEWS)[number]);
    return { view: i >= 0 ? i : (prev?.view ?? 0) };
  },
  render,
  step: (s, d) => ({ view: wrap(s.view + d, VIEWS.length) }),
  hotkey: (k) => {
    const lk = k.toLowerCase();
    if (lk === 'p') return { view: 2 };
    return lk in KEYS ? { view: KEYS[lk] } : null;
  },
  hud: (s) => describeView(s),
});
export default mod;
