// SPDX-License-Identifier: GPL-3.0-only
// Output page for an external display. It has no launcher: the phone sends run / stop / params / view / gesture / gate
// messages (output-protocol.ts) through the SecondScreen plugin, and this page reports state, logs, Hz and the flash gate
// back. The JavaScript interface `GGXROutput` exists only in the Presentation's WebView (SecondScreenPlugin.kt).
// Order matters: ./shim installs window.ggxr before the test host module evaluates.
import { defaultDescriptor, onTestBusy, onShimState, onTestLog, onViewChanged, runTest, sendGesture, setDisplayProvider, setParams, setView, stopTest } from './shim';
import { hostSnapshot, remoteAnalog, remoteHud, remoteKey } from '../../core/runner/host';
import badgeUrl from '../../core/assets/brand/gg_badge_small.png';
import { encodeMsg, parseToOutput, type FromOutput, type OutputDisplay } from './output-protocol';
import { applyLut } from './calibration';

const bridge = (window as unknown as { GGXROutput?: { post(json: string): void } }).GGXROutput;

function post(m: FromOutput): void {
  if (!bridge) return;
  let json: string;
  try { json = encodeMsg(m); } catch { return; } // a log payload that does not serialise is dropped, not fatal
  try { bridge.post(json); } catch { /* the phone side is gone */ }
}

let display: OutputDisplay | null = null;
setDisplayProvider(() => {
  const d = defaultDescriptor();
  const base = { ...d, internal: false, label: 'External display' };
  return display ? { ...base, label: display.label, pixels: { width: display.width, height: display.height }, refreshRate: Math.round(display.hz) || d.refreshRate } : base;
});

const idle = document.getElementById('idle') as HTMLElement;
(document.getElementById('idle-badge') as HTMLImageElement).src = badgeUrl;

let lastHz = 0;
/** Number of the last run message (the phone counts them); repeated in every state message. */
let runNo: number | undefined;
let lastState = '';
onShimState((s) => {
  idle.hidden = s.running;
  const key = `${s.running}|${s.testId}|${runNo}`; // this also fires for each new refresh rate reading
  if (key !== lastState) { lastState = key; post({ t: 'state', running: s.running, testId: s.testId, ...(runNo !== undefined ? { run: runNo } : {}) }); }
  if (s.hz > 0 && Math.abs(s.hz - lastHz) >= 0.1) { lastHz = s.hz; post({ t: 'hz', hz: s.hz }); }
});
onTestLog((event, data, testId) => post({ t: 'log', event, data, testId }));
onViewChanged((suite, view) => post({ t: 'view', suite, view }));
onTestBusy((block) => post({ t: 'busy', block }));

// The flash gate is the test host's own (#gate). Nobody can tap the glasses, so the phone shows the same warning and
// answers here by pressing the gate's own buttons; nothing else can pass it (swipes never do).
const gate = document.getElementById('gate') as HTMLElement;
new MutationObserver(() => post({ t: 'gate', shown: !gate.hidden })).observe(gate, { attributes: true, attributeFilter: ['hidden'] });

(window as unknown as { __ggxrOutput?: (raw: string) => void }).__ggxrOutput = (raw) => {
  const m = parseToOutput(raw);
  if (!m) return;
  switch (m.t) {
    case 'run':
      display = m.display ?? display;
      runNo = m.run;
      runTest(m.testId, m.params, m.view, { ...(m.viewParams ? { viewParams: m.viewParams } : {}), ...(m.resume ? { resume: m.resume } : {}) });
      break;
    case 'stop': stopTest(); break;
    case 'snapshot': post({ t: 'snapshot', snap: hostSnapshot() }); break;
    case 'params': setParams(m.params); break;
    case 'view': setView(m.view); break;
    case 'gesture': sendGesture(m.gesture); break;
    case 'hud': remoteHud(); break;
    case 'key': remoteKey(m.key, m.code); break;
    case 'pad': {
      const c = remoteAnalog({ lx: m.lx, ly: m.ly, rx: m.rx, ry: m.ry }, m.dtSec, performance.now());
      const v = c?.value;
      if (c && (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean')) post({ t: 'param', key: c.key, value: v });
      break;
    }
    case 'cal': applyLut(document.getElementById('stage') as HTMLElement, m.lut); break;
    case 'gate':
      if (!gate.hidden) (document.getElementById(m.ok ? 'gate-continue' : 'gate-cancel') as HTMLButtonElement).click();
      break;
  }
};

// Audio and video may start without a tap here (the plugin turns off the user-gesture rule for this WebView).
const dpr = window.devicePixelRatio || 1;
post({ t: 'ready', w: Math.round(window.innerWidth * dpr), h: Math.round(window.innerHeight * dpr), dpr });
