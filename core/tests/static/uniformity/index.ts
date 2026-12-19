// SPDX-License-Identifier: GPL-3.0-only
import { createStepModule, wrap } from '../_shared/stepper';
import { LEVELS, levelCode, render, type UniState } from './render';

const mod = createStepModule<UniState>({
  logName: 'uniformity',
  fromParams(p, prev) {
    const i = LEVELS.indexOf(Number(p.level) as (typeof LEVELS)[number]);
    return { level: i >= 0 ? i : (prev?.level ?? 3), zones: typeof p.zones === 'boolean' ? p.zones : (prev?.zones ?? false) };
  },
  render,
  step: (s, d) => ({ ...s, level: wrap(s.level + d, LEVELS.length) }),
  hotkey: (k, s) => (k === 'z' || k === 'Z' ? { ...s, zones: !s.zones } : null),
  vertical: (_g, s) => ({ ...s, zones: !s.zones }),
  hud: (s) => {
    const p = LEVELS[s.level];
    const c = levelCode(p);
    return `${p}%  code ${c}  (${c},${c},${c})  zones ${s.zones ? 'on' : 'off'}`;
  },
});
export default mod;
