// SPDX-License-Identifier: GPL-3.0-only
import { createStepModule, wrap } from '../_shared/stepper';
import { GAMMAS, VIEW_COUNT, describeView, render, type GammaState } from './render';

const mod = createStepModule<GammaState>({
  logName: 'gamma-check',
  fromParams(p, prev) {
    const v = p.view === 'all' ? 0 : GAMMAS.indexOf(Number(p.view) as (typeof GAMMAS)[number]) + 1;
    return { view: v > 0 || p.view === 'all' ? v : (prev?.view ?? 0) };
  },
  render,
  step: (s, d) => ({ view: wrap(s.view + d, VIEW_COUNT) }),
  hotkey: (k) => (k === '0' ? { view: 0 } : /^[1-5]$/.test(k) ? { view: Number(k) } : null),
  hud: describeView,
});
export default mod;
