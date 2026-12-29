// SPDX-License-Identifier: GPL-3.0-only
// Phone remote: connects to the host's LAN WebSocket as role 'remote', shows RemoteState and sends remote commands.
import '../core/ui/tokens.css';
import { GestureRecognizer } from '../core/runner/gestures';
import { appInfo } from '../app/lan/compat';
import { encode, parseMessage, PROTOCOL_VERSION, WS_PATH, type RemoteState } from '../app/lan/protocol';

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
let ws: WebSocket | null = null;
let state: RemoteState | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;

function send(m: Parameters<typeof encode>[0]): void { if (ws && ws.readyState === WebSocket.OPEN) ws.send(encode(m)); }
function cmd(c: string, args?: Record<string, unknown>): void {
  send({ t: 'remote', cmd: c, ...(args ? { args } : {}) });
  if ('vibrate' in navigator) navigator.vibrate(15);
}

function setStatus(text: string, ok: boolean): void {
  $('status').textContent = text;
  $('dot').classList.toggle('ok', ok);
}

function connect(): void {
  clearTimeout(retry);
  setStatus('Connecting', false);
  const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${WS_PATH}`);
  ws = sock;
  sock.onopen = () => send({ t: 'hello', v: PROTOCOL_VERSION, name: 'Phone remote', role: 'remote', caps: ['touch'], ...appInfo() });
  sock.onmessage = (ev) => {
    if (typeof ev.data !== 'string') return;
    const m = parseMessage(ev.data);
    if (!m) return;
    if (m.t === 'welcome') { $('title').textContent = m.hostName; setStatus('Connected', true); }
    else if (m.t === 'state') { state = m.state; render(); }
  };
  sock.onclose = (ev) => {
    if (ws === sock) ws = null;
    if (ev.code === 4401 || ev.code === 4429) { setStatus(ev.code === 4429 ? 'Too many wrong PINs, wait a minute' : 'Not paired. Scan the QR code in the HPDL app again', false); return; }
    setStatus('Disconnected, retrying', false);
    retry = setTimeout(connect, 2000);
  };
  sock.onerror = () => { /* onclose follows */ };
}

function button(label: string, onTap: () => void, cls = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  if (cls) b.className = cls;
  b.addEventListener('click', onTap);
  return b;
}

function render(): void {
  const s = state;
  const q = $('quick');
  q.hidden = !s?.quick;
  if (s?.quick) {
    $('q-text').textContent = s.quick.question;
    $('q-opts').replaceChildren(...s.quick.options.map((o) => button(o.label, () => cmd('quick-answer', { key: o.key }), 'pri')));
  }
  const pl = $('playlist');
  pl.hidden = !s?.playlist;
  if (s?.playlist) {
    const p = s.playlist;
    $('pl-info').textContent = `${p.title} · step ${p.step} of ${p.steps}${p.running ? (p.remainingSec !== undefined ? ` · ${Math.round(p.remainingSec)} s left` : ' · running') : ' · stopped'}`;
  }
  $('swap').hidden = !s?.swap;
  ($('swap-btn') as HTMLButtonElement).disabled = !s?.swap?.ok;
  $('swap-why').textContent = s?.swap?.reason ?? '';
  const cur = $('current');
  cur.hidden = !s?.current;
  if (s?.current) {
    $('cur-title').textContent = s.current.title;
    const views = s.current.views ?? [];
    $('views').replaceChildren(...views.map((v) => button(v.title, () => cmd('setView', { view: v.id }), v.id === s.current?.view ? 'on' : '')));
  }
  renderTests();
}

function renderTests(): void {
  const list = $('tests');
  const f = (($('filter') as HTMLInputElement).value || '').trim().toLowerCase();
  const tests = (state?.tests ?? []).filter((t) => !f || t.title.toLowerCase().includes(f) || t.group.toLowerCase().includes(f));
  const nodes: HTMLElement[] = [];
  let group = '';
  for (const t of tests) {
    if (t.group !== group) {
      group = t.group;
      const g = document.createElement('div');
      g.className = 'grp';
      g.textContent = group;
      nodes.push(g);
    }
    nodes.push(button(t.title, () => cmd('open', { testId: t.id }), state?.current?.testId === t.id ? 'on' : ''));
  }
  if (nodes.length === 0) {
    const e = document.createElement('div');
    e.className = 'grp';
    e.textContent = state ? 'No tests match' : 'Waiting for the host panel';
    nodes.push(e);
  }
  list.replaceChildren(...nodes);
}

$('filter').addEventListener('input', renderTests);
$('pl-start').addEventListener('click', () => cmd('playlist-start'));
$('pl-stop').addEventListener('click', () => cmd('playlist-stop'));
$('pl-next').addEventListener('click', () => cmd('playlist-next'));
$('prev').addEventListener('click', () => cmd('padNav', { delta: -1 }));
$('next').addEventListener('click', () => cmd('padNav', { delta: 1 }));
$('close').addEventListener('click', () => cmd('closeTest'));
$('swap-btn').addEventListener('click', () => cmd('swap-displays'));

// Swipe pad: the same recogniser the test window uses; gestures go to the host's test window (and its synced peers).
const pad = $('pad');
const rec = new GestureRecognizer({ shortSide: () => Math.min(pad.clientWidth, pad.clientHeight) }, (g) => {
  if (g === 'two-finger-hold') cmd('closeTest');
  else cmd('gesture', { gesture: g });
});
let tick: ReturnType<typeof setInterval> | undefined;
const stopTick = (): void => { if (tick !== undefined && !rec.active) { clearInterval(tick); tick = undefined; } };
pad.addEventListener('pointerdown', (e) => {
  pad.setPointerCapture(e.pointerId);
  rec.pointerDown(e.pointerId, e.clientX, e.clientY, e.timeStamp);
  if (tick === undefined) tick = setInterval(() => { rec.tick(performance.now()); stopTick(); }, 40);
});
pad.addEventListener('pointermove', (e) => rec.pointerMove(e.pointerId, e.clientX, e.clientY));
pad.addEventListener('pointerup', (e) => { rec.pointerUp(e.pointerId, e.clientX, e.clientY, e.timeStamp); stopTick(); });
pad.addEventListener('pointercancel', (e) => { rec.pointerCancel(e.pointerId); stopTick(); });

render();
connect();
