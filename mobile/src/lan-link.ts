// SPDX-License-Identifier: GPL-3.0-only
// "Connect to PC": parse what the user typed or pasted into a LAN host address of the desktop app's LAN sync
// (app/lan: default port 47820, 6-digit PIN). Accepts "192.168.1.20", "192.168.1.20:47820" or the desktop's pairing link
// "http://192.168.1.20:47820/?pin=123456" (the text of its QR code). Pure; the native side checks the address again.

export const DEFAULT_LAN_PORT = 47820;
export const LAST_HOST_KEY = 'ggxr.android.lan.lastHost.v1';

export interface LanTarget { host: string; port: number; pin?: string }
export type ParseResult = { ok: true; target: LanTarget } | { ok: false; reason: string };

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Private, link-local or carrier-grade NAT IPv4 (LAN and VPN overlays such as Tailscale). Public addresses are refused. */
export function isLanIpv4(host: string): boolean {
  const m = IPV4.exec(host);
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) return false;
  const [a, b] = o;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/** mDNS names (pc-name.local) are allowed too. */
export function isLanHost(host: string): boolean {
  return isLanIpv4(host) || /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.local$/i.test(host);
}

export const isPin = (s: string): boolean => /^\d{6}$/.test(s);

export function parseLanInput(text: string): ParseResult {
  const t = text.trim();
  if (!t) return { ok: false, reason: 'Enter the address shown in the desktop app (LAN sync), for example 192.168.1.20:47820.' };
  let host = '';
  let port = DEFAULT_LAN_PORT;
  let pin: string | undefined;
  if (/^https?:\/\//i.test(t)) {
    let u: URL;
    try { u = new URL(t); } catch { return { ok: false, reason: 'That link could not be read.' }; }
    if (u.protocol !== 'http:') return { ok: false, reason: 'The desktop LAN host uses an http:// link.' };
    host = u.hostname;
    if (u.port) port = Number(u.port);
    const p = u.searchParams.get('pin');
    if (p !== null) {
      if (!isPin(p)) return { ok: false, reason: 'The PIN in that link is not 6 digits.' };
      pin = p;
    }
  } else {
    const m = /^([^:/\s]+)(?::(\d{1,5}))?\/?$/.exec(t);
    if (!m) return { ok: false, reason: 'Use the form 192.168.1.20:47820.' };
    host = m[1];
    if (m[2]) port = Number(m[2]);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: 'The port must be a number from 1 to 65535.' };
  if (!isLanHost(host)) return { ok: false, reason: `${host} is not a local network address. The PC and this device must be on the same network.` };
  return { ok: true, target: { host: host.toLowerCase(), port, ...(pin ? { pin } : {}) } };
}

export const baseUrl = (t: LanTarget): string => `http://${t.host}:${t.port}`;
export const hostLabel = (t: LanTarget): string => `${t.host}:${t.port}`;
