// SPDX-License-Identifier: GPL-3.0-only
import { createStepModule, wrap } from '../_shared/stepper';
import { GREY_SURROUND, SIZES_PCT, render, windowRect, type AplState } from './render';

const mod = createStepModule<AplState>({
  logName: 'apl-windows',
  fromParams(p, prev) {
    const i = SIZES_PCT.indexOf(Number(p.size) as (typeof SIZES_PCT)[number]);
    return {
      size: i >= 0 ? i : (prev?.size ?? 3),
      grey: p.surround === 'grey' ? true : p.surround === 'black' ? false : (prev?.grey ?? false),
      label: typeof p.label === 'boolean' ? p.label : (prev?.label ?? false),
    };
  },
  render,
  step: (s, d) => ({ ...s, size: wrap(s.size + d, SIZES_PCT.length) }),
  hotkey: (k, s) => {
    if (k === 'g' || k === 'G') return { ...s, grey: !s.grey };
    if (k === 'l' || k === 'L') return { ...s, label: !s.label };
    return null;
  },
  vertical: (_g, s) => ({ ...s, grey: !s.grey }),
  hud: (s) => `${SIZES_PCT[s.size]}% area white window  surround ${s.grey ? `grey ${GREY_SURROUND}` : 'black 0'}`,
});
export { windowRect };
export default mod;
