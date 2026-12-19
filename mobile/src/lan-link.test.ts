// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { baseUrl, isLanIpv4, parseLanInput } from './lan-link';

describe('parseLanInput', () => {
  it('reads an address, an address with a port, and the pairing link of the QR code', () => {
    expect(parseLanInput('192.168.1.20')).toEqual({ ok: true, target: { host: '192.168.1.20', port: 47820 } });
    expect(parseLanInput(' 10.0.0.5:48000 ')).toEqual({ ok: true, target: { host: '10.0.0.5', port: 48000 } });
    expect(parseLanInput('http://192.168.1.20:47820/?pin=012345')).toEqual({ ok: true, target: { host: '192.168.1.20', port: 47820, pin: '012345' } });
    expect(parseLanInput('Gaming-PC.local')).toEqual({ ok: true, target: { host: 'gaming-pc.local', port: 47820 } });
    const r = parseLanInput('172.16.0.9:47821');
    expect(r.ok && baseUrl(r.target)).toBe('http://172.16.0.9:47821');
  });
  it('refuses public addresses, https, bad ports and bad PINs', () => {
    for (const t of ['', '8.8.8.8', 'example.com', 'https://192.168.1.2:47820/', '192.168.1.2:99999', '192.168.1.2:0', 'http://192.168.1.2:47820/?pin=12', '192.168.1.2/path', '999.1.1.1']) {
      expect(parseLanInput(t).ok, t).toBe(false);
    }
  });
});

describe('isLanIpv4', () => {
  it('knows the private ranges', () => {
    expect(['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.1.1', '100.64.0.1', '100.127.0.1'].every(isLanIpv4)).toBe(true);
    expect(['172.15.0.1', '172.32.0.1', '100.128.0.1', '11.0.0.1', '1.2.3'].some(isLanIpv4)).toBe(false);
  });
});
