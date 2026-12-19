// SPDX-License-Identifier: GPL-3.0-only
import { createStepModule, wrap } from '../_shared/stepper';
import { VIEWS, render, type MuraState } from './render';

const mod = createStepModule<MuraState>({
  logName: 'mura-burnin',
  fromParams(p, prev) {
    const i = Number(p.view);
    return { view: Number.isInteger(i) && i >= 0 && i < VIEWS.length ? i : (prev?.view ?? 0) };
  },
  render,
  step: (s, d) => ({ view: wrap(s.view + d, VIEWS.length) }),
  hotkey: (k, s) => {
    const n = k === '0' ? 9 : /^[1-9]$/.test(k) ? Number(k) - 1 : -1;
    return n >= 0 && n < VIEWS.length ? { ...s, view: n } : null;
  },
  hud: (s) => {
    const v = VIEWS[s.view];
    return `${s.view + 1}/${VIEWS.length}  ${v.name}  (${v.rgb[0]},${v.rgb[1]},${v.rgb[2]})`;
  },
});
export default mod;
