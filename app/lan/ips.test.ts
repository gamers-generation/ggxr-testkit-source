// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { pickLanIps } from './ips';

const v4 = (address: string, internal = false) => ({ address, family: 'IPv4', internal });

describe('lan ips', () => {
  it('skips loopback, link-local and virtual adapters, prefers 192.168', () => {
    const ips = pickLanIps({
      Loopback: [v4('127.0.0.1', true)],
      'vEthernet (WSL)': [v4('172.20.0.1')],
      'VirtualBox Host-Only Network': [v4('192.168.56.1')],
      Ethernet: [v4('10.0.0.5')],
      'Wi-Fi': [v4('192.168.1.20'), { address: 'fe80::1', family: 'IPv6', internal: false }],
      Weird: [v4('169.254.3.3')],
    });
    expect(ips).toEqual(['192.168.1.20', '10.0.0.5']);
  });
  it('falls back to virtual adapters when nothing else exists', () => {
    expect(pickLanIps({ 'vEthernet (Default Switch)': [v4('172.30.0.1')] })).toEqual(['172.30.0.1']);
  });
});
