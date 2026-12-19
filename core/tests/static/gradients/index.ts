// SPDX-License-Identifier: GPL-3.0-only
import { createStepModule } from '../_shared/stepper';
import { CHANNELS, MODES, fromStepIndex, render, stepIndex, type Dir, type GradState } from './render';

const mod = createStepModule<GradState>({
  logName: 'gradients',
  fromParams(p, prev) {
    const ch = CHANNELS.indexOf(p.channel as (typeof CHANNELS)[number]);
    const mo = MODES.indexOf(p.mode as (typeof MODES)[number]);
    const dir: Dir = p.direction === 'v' ? 'v' : p.direction === 'h' ? 'h' : (prev?.dir ?? 'h');
    return {
      channel: ch >= 0 ? ch : (prev?.channel ?? 0),
      mode: mo >= 0 ? mo : (prev?.mode ?? 0),
      dir,
    };
  },
  render,
  step: (s, d) => fromStepIndex(stepIndex(s) + d, s.dir),
  hotkey: (k, s) => {
    const lk = k.toLowerCase();
    if (lk === 'd') return { ...s, dir: s.dir === 'h' ? 'v' : 'h' };
    if (lk === 't') return { ...s, mode: 1 - s.mode };
    return null;
  },
  vertical: (_g, s) => ({ ...s, dir: s.dir === 'h' ? 'v' : 'h' }),
  hud: (s) =>
    `${CHANNELS[s.channel]} ramp  ${MODES[s.mode] === 'stepped' ? '8-bit stepped (256 equal bands)' : '10-bit-look ordered dither'}  ${s.dir === 'h' ? 'horizontal' : 'vertical'}`,
});
export default mod;
