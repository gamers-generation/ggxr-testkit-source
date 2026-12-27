// SPDX-License-Identifier: GPL-3.0-only
// LAN popover (P4): host on/off, URL + PIN + QR, peers, and "Join a host".
import type { DisplayDescriptor, GgxrApi, LanPeerInfo, LanStatus } from '../../app/shared';
import { UPDATE_MESSAGE } from '../../app/lan/compat';
import { pickerName } from '../../app/display-name';
import { btn, checkbox, fmtMs, h, labelled, select, svgNode, textInput } from './dom';

const NOTE_KEY = 'ggxr.lan.noteShown';
const NAME_KEY = 'ggxr.lan.deviceName';

export const ROLE_LABEL: Record<string, string> = { 'app-client': 'GGXR app', 'browser-client': 'Browser', remote: 'Phone remote' };
const STATE_LABEL: Record<string, string> = { idle: 'idle', preparing: 'loading', ready: 'ready', revealed: 'started', straggler: 'late', failed: 'failed' };

/** Text of the top-bar chip: off / on with peers / joined. */
export function lanChipText(s: LanStatus | null): string {
  if (!s) return 'off';
  const update = (e: string | null): string => (e?.startsWith(UPDATE_MESSAGE) ? ' · update needed' : '');
  if (s.joined?.connected) return `joined ${s.joined.hostName ?? s.joined.addr ?? ''}`.trim() + update(s.joined.error);
  if (!s.enabled) return 'off';
  const n = s.peers.length;
  return `on · ${n} peer${n === 1 ? '' : 's'}${update(s.error)}`;
}

export interface LanDeps {
  api: GgxrApi;
  button: HTMLElement;
  line: HTMLElement;
  pop: HTMLElement;
  displays(): DisplayDescriptor[];
  selectedDisplay(): number | null;
  /** Human name of a test id ("Solid colour" for solid-color). */
  titleOf?(testId: string): string;
}

export interface LanPanel { refresh(): Promise<void>; status(): LanStatus | null; render(s: LanStatus | null): void }

export function initLan(d: LanDeps): LanPanel {
  let st: LanStatus | null = null;
  let showNote = false;
  let busy = false;
  let joinAddr = '';
  let joinPin = '';
  let joinDisplay: number | null = null;
  let joinMsg = '';
  let joinName = '';
  try { joinName = localStorage.getItem(NAME_KEY) ?? ''; } catch { /* not saved */ }
  if (!joinName) joinName = 'GGXR PC';

  const hasFocus = (): boolean => d.pop.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement;

  function peerRow(p: LanPeerInfo): HTMLElement {
    const row = h('tr');
    const cell = (t: string, cls = ''): HTMLElement => { const c = h('td', cls, t); return c; };
    /** A live measured value: the dot is green while the peer reports it, grey when it has not. */
    const live = (v: number | null): HTMLElement => {
      const c = h('td', 'num');
      c.append(h('span', 'live-dot' + (v === null ? ' stale' : '')), fmtMs(v, 2));
      return c;
    };
    row.append(
      cell(p.name), cell(ROLE_LABEL[p.role] ?? p.role), cell(p.addr, 'mono'),
      live(p.offsetMs), live(p.rttMs),
      cell(p.lastErrorMs === null ? '-' : `${p.lastErrorMs > 0 ? '+' : ''}${p.lastErrorMs.toFixed(2)} ms`, 'num'),
      cell(STATE_LABEL[p.state] ?? p.state, `st st-${p.state}`),
    );
    return row;
  }

  function render(s: LanStatus | null): void {
    st = s;
    d.line.textContent = lanChipText(s);
    d.button.classList.toggle('on', !!(s && (s.enabled || s.joined?.connected)));
    if (hasFocus()) return; // do not rebuild the form while typing; the chip text above is enough
    d.pop.replaceChildren();
    d.pop.append(h('h2', '', 'LAN sync'));

    // --- host ---
    const row = h('div', 'lan-row');
    const toggle = checkbox(!!s?.enabled, (on) => { void setHost(on); });
    toggle.id = 'lan-toggle';
    toggle.disabled = busy;
    const tl = h('label', 'lan-toggle');
    tl.htmlFor = 'lan-toggle';
    tl.append(toggle, h('span', '', 'Share over LAN'));
    row.append(tl, h('span', 'muted small', 'Off by default. Lets other PCs, browsers and a phone start tests in sync'));
    d.pop.append(row);
    if (showNote) d.pop.append(h('div', 'lan-note', 'Windows may ask to allow the app on Private networks. Choose Private only.'));
    if (s?.error) d.pop.append(h('div', 'warn small', s.error));

    if (s?.enabled) {
      const box = h('div', 'lan-host');
      const left = h('div', 'lan-info');
      left.append(h('div', 'lan-l', 'Open on a phone or browser'));
      for (const u of s.urls.length ? s.urls : s.url ? [s.url] : []) left.append(h('div', 'path', u.replace(/\?pin=\d+$/, '')));
      left.append(h('div', 'lan-l', 'PIN'));
      left.append(h('div', 'lan-pin', s.pin ?? ''));
      left.append(h('div', 'muted small', 'Scan the code or enter the PIN. A new PIN is made each time LAN is turned on.'));
      box.append(left);
      if (s.qrSvg) {
        const q = h('div', 'lan-qr');
        const node = svgNode(s.qrSvg);
        if (node) q.append(node);
        box.append(q);
      }
      d.pop.append(box);

      d.pop.append(h('h2', 'sub-h', `Peers ${s.peers.length}`));
      if (s.peers.length === 0) d.pop.append(h('div', 'muted small', 'Nobody is connected yet'));
      else {
        const t = h('table', 'peers');
        const head = h('tr');
        for (const c of ['Name', 'Role', 'Address', 'Clock offset', 'RTT', 'Last start error', 'State']) head.append(h('th', ['Clock offset', 'RTT', 'Last start error'].includes(c) ? 'num' : '', c));
        t.append(head, ...s.peers.map(peerRow));
        d.pop.append(t);
      }
      if (s.lastRun) {
        const r = s.lastRun;
        d.pop.append(h('div', 'muted small', `Last synced run: ${d.titleOf?.(r.testId) ?? r.testId} · spread ${r.spreadMs.toFixed(1)} ms${r.stragglers.length ? ` · late: ${r.stragglers.join(', ')}` : ''}`));
      }
    }

    // --- join ---
    d.pop.append(h('h2', 'sub-h', 'Join a host'));
    const j = s?.joined;
    if (j?.connected) {
      d.pop.append(h('div', '', `Joined ${j.hostName ?? j.addr ?? 'a host'} (${j.addr ?? ''})`));
      if (j.clock) d.pop.append(h('div', 'muted small', `Clock offset ${fmtMs(j.clock.offsetMs, 2)} · RTT ${fmtMs(j.clock.rttMs, 2)} · spread ${fmtMs(j.clock.spreadMs, 2)}`));
      if (j.error) d.pop.append(h('div', 'warn small', j.error));
      d.pop.append(h('div', 'row', ''));
      (d.pop.lastElementChild as HTMLElement).append(btn('Leave', () => { void d.api.lanLeave().then(render); }));
    } else {
      const form = h('div', 'lan-join');
      const addr = textInput(joinAddr, (v) => { joinAddr = v; }, { placeholder: 'Host address', size: 24 });
      const pin = textInput(joinPin, (v) => { joinPin = v.replace(/\D/g, '').slice(0, 6); }, { placeholder: '6-digit PIN', size: 10, maxLength: 6 });
      pin.inputMode = 'numeric';
      const name = textInput(joinName, (v) => { joinName = v; }, { placeholder: 'This device', size: 16, maxLength: 60 });
      const disp = d.displays();
      const sel = select(disp.map((x) => ({ value: String(x.id), label: pickerName(x.label, x.identity) })), String(joinDisplay ?? d.selectedDisplay() ?? disp[0]?.id ?? ''), (v) => { joinDisplay = Number(v); });
      form.append(labelled('Host address', addr), labelled('PIN', pin), labelled('Device name', name), labelled('Show tests on', sel));
      const go = btn('Join', () => {
        if (!joinAddr.trim() || !/^\d{6}$/.test(joinPin)) { joinMsg = 'Enter the host address and the 6-digit PIN'; render(st); return; }
        try { localStorage.setItem(NAME_KEY, joinName); } catch { /* not saved */ }
        joinMsg = 'Joining';
        render(st);
        const displayId = joinDisplay ?? d.selectedDisplay() ?? undefined;
        void d.api.lanJoin(joinAddr.trim(), joinPin, joinName.trim() || 'GGXR PC', displayId !== undefined ? { displayId } : {}).then((r) => {
          joinMsg = r.ok ? '' : r.error ?? 'Could not join';
          render(r.status);
        });
      }, 'primary');
      form.append(go);
      d.pop.append(form);
      if (joinMsg || j?.error) d.pop.append(h('div', 'warn small', joinMsg || j?.error || ''));
    }
  }

  async function setHost(on: boolean): Promise<void> {
    busy = true;
    if (on) {
      let seen = false;
      try { seen = localStorage.getItem(NOTE_KEY) === '1'; } catch { /* not saved */ }
      if (!seen) { showNote = true; try { localStorage.setItem(NOTE_KEY, '1'); } catch { /* not saved */ } }
    }
    render(st);
    try { render(on ? await d.api.lanHostStart() : await d.api.lanHostStop()); } finally { busy = false; }
    if (!on) showNote = false;
    render(st);
  }

  d.api.onLanStatus((s) => render(s));
  async function refresh(): Promise<void> {
    try { render(await d.api.lanStatus()); } catch { render(null); }
  }
  render(null);
  return { refresh, status: () => st, render };
}
