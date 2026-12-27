// SPDX-License-Identifier: GPL-3.0-only
import { createStepModule, wrap } from '../_shared/stepper';
import { FIELDS, render, type UniState } from './render';

/** Digit keys 1-9, 0: the low greys and tints used for mura and burn-in (Grey 128 is the 50% level). */
const DIGITS = ['grey16', 'grey32', 'grey64', '50', 'red32', 'green32', 'blue32', 'red64', 'green64', 'blue64'];
const indexOf = (value: unknown): number => FIELDS.findIndex((f) => f.value === String(value));

const mod = createStepModule<UniState>({
  logName: 'uniformity',
  fromParams(p, prev) {
    const i = indexOf(p.level);
    return { level: i >= 0 ? i : (prev?.level ?? indexOf('50')), zones: typeof p.zones === 'boolean' ? p.zones : (prev?.zones ?? false) };
  },
  render,
  step: (s, d) => ({ ...s, level: wrap(s.level + d, FIELDS.length) }),
  hotkey: (k, s) => {
    if (k === 'z' || k === 'Z') return { ...s, zones: !s.zones };
    if (!/^[0-9]$/.test(k)) return null;
    return { ...s, level: indexOf(DIGITS[k === '0' ? 9 : Number(k) - 1]) };
  },
  vertical: (_g, s) => ({ ...s, zones: !s.zones }),
  hud: (s) => {
    const f = FIELDS[s.level];
    const [r, g, b] = f.rgb;
    const what = f.name.endsWith('%') ? `${f.name}  code ${r}` : f.name;
    return `${what}  (${r},${g},${b})  zones ${s.zones ? 'on' : 'off'}`;
  },
});
export default mod;
