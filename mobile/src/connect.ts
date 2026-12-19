// SPDX-License-Identifier: GPL-3.0-only
// "Connect to PC": join the desktop app's LAN sync host (app/lan) as its phone remote or as a second screen.
// The desktop serves both pages itself (/remote and /client) and they speak the existing protocol over its WebSocket, so
// this tab only pairs: the native LanClient plugin opens a separate in-app WebView on http://<pc>:<port>, posts the PIN to
// /pair (the PIN never goes into a URL), and opens /remote or /client once the host has set its session cookie.
// That page has the PC's origin, so the host's Origin check and cookie work exactly as they do in Chrome.
import { registerPlugin } from '@capacitor/core';
import { isNative } from './display-modes';
import { baseUrl, hostLabel, isPin, LAST_HOST_KEY, parseLanInput, type LanTarget } from './lan-link';

export type LanMode = 'remote' | 'client';

interface LanClientPlugin {
  open(o: { host: string; port: number; pin: string; mode: LanMode }): Promise<void>;
}

const web: LanClientPlugin = {
  // Browser preview: the desktop's own pairing link does the same job in a new tab.
  async open({ host, port, pin, mode }) { window.open(`${baseUrl({ host, port })}/?pin=${pin}&to=${mode}`, '_blank', 'noopener'); },
};
const LanClient: LanClientPlugin = isNative() ? registerPlugin<LanClientPlugin>('LanClient') : web;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function field(label: string, control: HTMLElement): HTMLLabelElement {
  const l = el('label', 'fld');
  l.append(el('span', 'fld-l', label), control);
  return l;
}

interface BarcodeDetectorLike { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> }
type BarcodeDetectorCtor = (new (o: { formats: string[] }) => BarcodeDetectorLike) & { getSupportedFormats?(): Promise<string[]> };

/** QR scanning only where the WebView has the Shape Detection API (no extra library, no Play Services). */
async function qrSupported(): Promise<BarcodeDetectorCtor | null> {
  const BD = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  if (!BD) return null;
  try { const f = await BD.getSupportedFormats?.(); return f && !f.includes('qr_code') ? null : BD; } catch { return null; }
}

export function renderConnect(root: HTMLElement): void {
  root.replaceChildren();
  root.append(el('h2', '', 'Connect to the PC app'));
  root.append(el('p', 'm', 'On the PC, open LAN sync in the GGXR Test Kit and turn the host on. It shows an address and a 6-digit PIN. Both devices must be on the same network.'));

  let last = '';
  try { last = localStorage.getItem(LAST_HOST_KEY) ?? ''; } catch { /* no storage */ }
  const addr = el('input'); addr.type = 'text'; addr.value = last; addr.placeholder = '192.168.1.20:47820'; addr.autocomplete = 'off'; addr.spellcheck = false; addr.inputMode = 'url';
  const pin = el('input'); pin.type = 'password'; pin.inputMode = 'numeric'; pin.maxLength = 6; pin.autocomplete = 'off'; pin.placeholder = '6 digits';
  const mode = el('select');
  for (const [v, label] of [['remote', 'Remote: control the PC app from here'], ['client', 'Second screen: run synced tests on this screen']] as const) {
    const o = el('option', '', label); o.value = v; mode.append(o);
  }
  const msg = el('p', 'small', '');
  const go = el('button', 'btn', 'Connect');
  go.type = 'button';
  const note = (t: string, bad: boolean): void => { msg.textContent = t; msg.className = `small ${bad ? 'warn' : 'ok'}`; };

  // A pasted pairing link carries the PIN: move it into the PIN field and keep only the address visible.
  addr.addEventListener('change', () => {
    const r = parseLanInput(addr.value);
    if (r.ok && r.target.pin) { pin.value = r.target.pin; addr.value = hostLabel(r.target); }
  });

  go.addEventListener('click', () => {
    const r = parseLanInput(addr.value);
    if (!r.ok) { note(r.reason, true); return; }
    const p = r.target.pin ?? pin.value.trim();
    if (!isPin(p)) { note('Enter the 6-digit PIN shown on the PC.', true); return; }
    connect(r.target, p, mode.value as LanMode);
  });

  function connect(t: LanTarget, p: string, m: LanMode): void {
    try { localStorage.setItem(LAST_HOST_KEY, hostLabel(t)); } catch { /* not remembered */ }
    addr.value = hostLabel(t);
    pin.value = '';
    note(`Opening ${hostLabel(t)}. Back returns here.`, false);
    LanClient.open({ host: t.host, port: t.port, pin: p, mode: m }).catch((err: unknown) => note(`Could not connect: ${String(err instanceof Error ? err.message : err)}`, true));
  }

  const form = el('div', 'fov-form');
  form.append(field('PC address', addr), field('PIN', pin), field('Use this device as', mode), go);
  root.append(form, msg);

  const scanRow = el('div', 'row');
  root.append(scanRow);
  void qrSupported().then((BD) => {
    if (!BD) {
      scanRow.append(el('p', 'na', 'QR scanning is not available in this Android WebView. Type the address, or paste the pairing link from the QR code (most camera apps can copy it).'));
      return;
    }
    const scan = el('button', 'btn alt', 'Scan the QR code');
    scan.type = 'button';
    scan.addEventListener('click', () => { void scanQr(BD, (text) => {
      const r = parseLanInput(text);
      if (!r.ok) { note(r.reason, true); return; }
      addr.value = hostLabel(r.target);
      if (r.target.pin) pin.value = r.target.pin;
      note('Code read. Pick how to use this device, then Connect.', false);
    }, (t) => note(t, true)); });
    scanRow.append(scan);
  });

  root.append(el('h2', '', 'What each mode does'));
  const ul = el('ul', 'entries');
  for (const t of [
    'Remote: the PC app\'s test list, views, playlists and quick-check answers, plus a swipe pad. Tests run on the PC\'s screens.',
    'Second screen: this device joins synced runs started on the PC (same test, same start time). Tests come from the PC app, including its media.',
    'The pairing lasts two hours, or until the PC turns LAN sync off or makes a new PIN.',
  ]) { const li = el('li'); li.append(el('span', 's', t)); ul.append(li); }
  root.append(ul);
}

/** Full-screen camera preview until a QR code is read (or Cancel). The camera opens only here, on the user's tap. */
async function scanQr(BD: BarcodeDetectorCtor, onText: (t: string) => void, onError: (t: string) => void): Promise<void> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch (err) { onError(`The camera could not be opened (${String(err instanceof Error ? err.name : err)}).`); return; }
  const layer = el('div', 'scan');
  const video = el('video');
  video.muted = true; video.playsInline = true; video.srcObject = stream;
  const cancel = el('button', 'btn alt', 'Cancel');
  cancel.type = 'button';
  layer.append(video, el('p', 'm', 'Point the camera at the QR code in the PC app.'), cancel);
  document.body.append(layer);
  let done = false;
  const finish = (): void => { done = true; for (const t of stream.getTracks()) t.stop(); layer.remove(); };
  cancel.addEventListener('click', finish);
  void video.play().catch(() => undefined);
  const det = new BD({ formats: ['qr_code'] });
  while (!done) {
    await new Promise((r) => setTimeout(r, 250));
    if (done || video.readyState < 2) continue;
    try {
      const codes = await det.detect(video);
      if (codes.length) { finish(); onText(codes[0].rawValue); }
    } catch { /* next frame */ }
  }
}
