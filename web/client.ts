// SPDX-License-Identifier: GPL-3.0-only
// Browser client entry. Order matters: the shim defines window.ggxr before the test host module evaluates.
import { onShimStatus, startShim, stopRunLocal } from './shim';
import '../core/runner/host';

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const bar = $('bar');
let wake: { release(): Promise<void> } | null = null;

async function requestWake(): Promise<void> {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } };
    wake = (await nav.wakeLock?.request('screen')) ?? null;
  } catch { /* not allowed or not supported */ }
}

$('fs').addEventListener('click', () => {
  void document.documentElement.requestFullscreen?.().catch(() => undefined);
  void requestWake();
  try { const ac = new AudioContext(); void ac.resume(); } catch { /* no audio */ }
  $('note').textContent = 'Fullscreen requested. Waiting for the host to start a test.';
});
$('close').addEventListener('click', () => stopRunLocal());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && wake) void requestWake(); });

const f1 = (n: number | null): string => (n === null ? '-' : `${n.toFixed(1)} ms`);
/** A measured value with the live dot: green while connected, grey otherwise. */
function setLive(id: string, text: string, live: boolean): void {
  const el = $(id);
  el.replaceChildren();
  if (text === '-') { el.textContent = '-'; return; }
  const dot = document.createElement('span');
  dot.className = 'live-dot' + (live ? '' : ' stale');
  el.append(dot, text);
}
onShimStatus((s) => {
  $('host').textContent = s.hostName || '-';
  $('state').textContent = s.state === 'connected' ? (s.running ? 'running a test' : 'connected') : s.detail ? `${s.state}: ${s.detail}` : s.state;
  const live = s.state === 'connected';
  setLive('offset', f1(s.offsetMs), live);
  setLive('rtt', s.rttMs === null ? '-' : `${f1(s.rttMs)} (spread ${f1(s.spreadMs)})`, live);
  setLive('hz', s.hz > 0 ? `${s.hz} Hz` : '-', live);
  $('dot').classList.toggle('ok', s.state === 'connected');
  // The status page covers the screen only while no test runs.
  bar.hidden = s.running;
  $('close').hidden = !s.running;
});

startShim();
