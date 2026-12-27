// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { LanStatus } from '../../app/shared';
import { lanChipText } from './lanpanel';

const base: LanStatus = { enabled: false, port: null, ips: [], pin: null, url: null, urls: [], qrSvg: null, peers: [], joined: null, lastRun: null, error: null };
const peer = { id: 'a', name: 'A', role: 'remote' as const, addr: '1.2.3.4', offsetMs: null, rttMs: null, spreadMs: null, lastErrorMs: null, state: 'idle' as const };

describe('LAN chip', () => {
  it('shows off, on with the peer count, and joined', () => {
    expect(lanChipText(null)).toBe('off');
    expect(lanChipText(base)).toBe('off');
    expect(lanChipText({ ...base, enabled: true })).toBe('on · 0 peers');
    expect(lanChipText({ ...base, enabled: true, peers: [peer] })).toBe('on · 1 peer');
    expect(lanChipText({ ...base, enabled: true, peers: [peer, peer] })).toBe('on · 2 peers');
    expect(lanChipText({ ...base, joined: { connected: true, addr: '1.2.3.4:47820', hostName: 'DESKTOP', clock: null, error: null } })).toBe('joined DESKTOP');
  });

  it('says when the other device needs an update, on the host and on the peer', () => {
    const e = 'Update the app on the other device';
    expect(lanChipText({ ...base, enabled: true, peers: [peer], error: `${e}: A` })).toBe('on · 1 peer · update needed');
    expect(lanChipText({ ...base, joined: { connected: true, addr: '1.2.3.4:47820', hostName: 'DESKTOP', clock: null, error: e } })).toBe('joined DESKTOP · update needed');
  });
});
